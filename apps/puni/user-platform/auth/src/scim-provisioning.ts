import { type SCIMProjection, scim, type SCIMOptions } from '@better-auth/scim';
import { type } from 'arktype';
import { APIError, type BetterAuthPlugin, type DBTransactionAdapter } from 'better-auth';
import { createAuthMiddleware, isAPIError } from 'better-auth/api';
import type { PuniNamedErrorBody } from '@puni-monorepo/user-platform-contracts';
import {
  type PuniNamedRefusal,
  type PuniScimResolution,
  roleOfScimGroup,
} from '@puni-monorepo/user-platform-domain';
import {
  projectScimPerson,
  type PuniScimProjection,
  type PuniScimProjectionPorts,
  type PuniScimUser,
  resolveScimUser,
  scimAddressChangeRefusal,
  takenAddress,
  takenAddressRefusal,
} from '@puni-monorepo/user-platform-identity';
import {
  applyDirectoryChange,
  type PuniDirectoryPorts,
} from '@puni-monorepo/user-platform-organizations';
import { PuniScimConnectionUnnamed, PuniScimUserUnreadable } from './failures';
import { refusalOf } from './named-refusal';

export interface PuniScimResolver {
  readonly resolveScimUser: (user: PuniScimUser) => Promise<PuniScimResolution>;
  /** Why the running transaction may create no account with this address. */
  readonly takenAddressRefusal: (email: string) => Promise<PuniNamedErrorBody | undefined>;
  /** Why the directory of `organization` may not move a person to `email`, in that transaction. */
  readonly addressChangeRefusal: (moved: {
    readonly organization: string;
    readonly email: string;
  }) => Promise<PuniNamedErrorBody | undefined>;
  /** Projects the person, or names why the directory may not make them a member. */
  readonly projectScimPerson: (
    projection: PuniScimProjection,
  ) => Promise<PuniNamedRefusal | undefined>;
}

type PuniScimResolverPorts = Parameters<typeof resolveScimUser>[0] &
  Parameters<typeof takenAddressRefusal>[0] &
  Parameters<typeof scimAddressChangeRefusal>[0] &
  Omit<PuniScimProjectionPorts, 'applyDirectoryRole'> &
  PuniDirectoryPorts;

/** The SCIM plugin's view of the rules, each over the ports `portsOf` gives at the time it is asked. */
export function scimResolverOf(portsOf: () => PuniScimResolverPorts): PuniScimResolver {
  return {
    resolveScimUser: (user) => resolveScimUser(portsOf(), user),
    takenAddressRefusal: (email) => takenAddressRefusal(portsOf(), email),
    addressChangeRefusal: (moved) => scimAddressChangeRefusal(portsOf(), moved),
    projectScimPerson: (projection) => {
      const ports = portsOf();
      const applyDirectoryRole = (change: Parameters<typeof applyDirectoryChange>[1]) =>
        applyDirectoryChange(ports, change);
      return projectScimPerson({ ...ports, applyDirectoryRole }, projection);
    },
  };
}

const creationPath = '/scim/v2/Users';
const statuses = {
  invalidValue: ['BAD_REQUEST', '400'],
  uniqueness: ['CONFLICT', '409'],
} as const;

/** As SCIM writes an error, which has no field for its name, so the name begins the detail. */
function scimRefusalOf(
  { error, error_description: description }: PuniNamedErrorBody,
  scimType: keyof typeof statuses,
) {
  const [name, status] = statuses[scimType];
  const schemas = ['urn:ietf:params:scim:api:messages:2.0:Error'];
  return new APIError(name, { schemas, status, detail: `${error}: ${description}`, scimType });
}

/** As SCIM writes a refusal of the rules, which it names a conflict only where an account is in the way. */
function scimRefusalOfDecision({ error, reason }: PuniNamedRefusal) {
  return scimRefusalOf(
    { error, error_description: reason },
    error === 'scim-account-not-member' ? 'uniqueness' : 'invalidValue',
  );
}

/** The addresses of a user row as the SCIM plugin 1.7.30 stores them. */
const storedScimUser = type({
  userName: 'string',
  primaryEmail: 'string',
  serializedEmails: type('string.json.parse').to([{ value: 'string' }, '[]']),
});

/** The user name and every email address of the person's active sources. */
async function addressesOf(
  database: DBTransactionAdapter,
  sources: readonly { readonly id: string; readonly active: boolean }[],
): Promise<string[]> {
  const ids = sources.filter(({ active }) => active).map(({ id }) => id);
  if (ids.length === 0) return [];
  const rows = await database.findMany<unknown>({
    model: 'scimUser',
    where: [{ field: 'id', value: ids, operator: 'in' }],
  });
  return rows.flatMap((row) => {
    const user = storedScimUser(row);
    if (user instanceof type.errors) {
      throw new PuniScimUserUnreadable({ details: { problem: user.summary } });
    }
    return [user.userName, user.primaryEmail, ...user.serializedEmails.map(({ value }) => value)];
  });
}

/** Where the person's sources are gone, the directory that held them last, decommissioned or deleted. */
async function formerConnectionOf(
  database: DBTransactionAdapter,
  { organization, person }: { readonly organization: string; readonly person: string },
): Promise<string | undefined> {
  const where = [
    { field: 'userId', value: person },
    { field: 'provisioningDomainId', value: organization },
  ];
  for (const model of ['scimUser', 'scimIdentityTombstone']) {
    const row = await database.findOne<{ readonly connectionId: string }>({ model, where });
    if (row !== null) return row.connectionId;
  }
  return undefined;
}

function projectionOf({ projectScimPerson }: PuniScimResolver): SCIMProjection {
  return {
    roles: {
      map: ({ source }) => {
        const role = roleOfScimGroup(source.displayName);
        return role === undefined ? [] : [role];
      },
      exists: ({ role }) => roleOfScimGroup(role) === role,
    },
    async reconcileUser(state, { database }) {
      const { provisioningDomainId: organization, userId: person, active, sources, grants } = state;
      const connection =
        sources[0]?.connectionId ?? (await formerConnectionOf(database, { organization, person }));
      const by =
        connection === undefined
          ? { kind: 'system' as const }
          : { kind: 'scim-connection' as const, id: connection };
      const roles = grants.map(({ role }) => role);
      const addresses = await addressesOf(database, sources);
      const refusal = await projectScimPerson({
        organization,
        person,
        active,
        roles,
        addresses,
        by,
      });
      if (refusal !== undefined) throw scimRefusalOfDecision(refusal);
    },
  };
}

/**
 * The plugin of the store's schema, with its `schema` as that has it, asking auth whom a user is and
 * projecting each person it changes to the membership path.
 */
export function scimPluginOf<Schema extends BetterAuthPlugin['schema']>(
  { options, schema }: { readonly options: SCIMOptions; readonly schema: Schema },
  resolver: PuniScimResolver,
) {
  const { resolveScimUser } = resolver;
  const plugin = scim({
    ...options,
    projection: projectionOf(resolver),
    identity: {
      resolveUser: async ({ provisioningDomainId: organization, resource }) => {
        const { userName, primaryEmail } = resource;
        const emails = resource.emails.map(({ value }) => value);
        const resolution = await resolveScimUser({ organization, userName, primaryEmail, emails });
        switch (resolution.outcome) {
          case 'create':
            return { action: 'create' };
          case 'link':
            return { action: 'link', userId: resolution.person, profile: 'preserve' };
          case 'refused':
            throw scimRefusalOfDecision(resolution);
        }
      },
    },
  });
  return { ...plugin, schema };
}

type HookContext = { readonly path?: string | undefined } | null;

/** Judges each new account in the transaction that writes it, whatever it was decided on before. */
export function refuseTakenAddressOf({ takenAddressRefusal }: PuniScimResolver) {
  return async ({ email }: { readonly email: string }, context: HookContext): Promise<void> => {
    const refusal = await takenAddressRefusal(email);
    if (refusal === undefined) return;
    throw context?.path === creationPath
      ? scimRefusalOf(refusal, 'uniqueness')
      : refusalOf(refusal);
  };
}

/** How the plugin words it, which tells it by no code from its other conflicts. */
const pluginTakenAddress = 'A Better Auth User already uses this email';

/**
 * Names the refusal where an account got the address after the resolver found it free and before
 * the plugin's transaction, which looks for one before the account is written.
 */
export const takenAddressHook = {
  matcher: ({ path }: { readonly path?: string | undefined }) => path === creationPath,
  // eslint-disable-next-line @typescript-eslint/require-await -- better-auth's hooks are asynchronous
  handler: createAuthMiddleware(async ({ context: { returned } }) => {
    if (!isAPIError(returned) || returned.message !== pluginTakenAddress) return;
    throw scimRefusalOf(takenAddress, 'uniqueness');
  }),
};

/** The resolver lets SCIM create an account only at a verified domain, so its address is proven. */
export function isCreatedByScim(context: HookContext): boolean {
  return context?.path === creationPath;
}

interface ScimHookContext {
  readonly path?: string | undefined;
  readonly context: object;
}

function organizationOfScim(context: ScimHookContext): string {
  const connection: unknown = Reflect.get(context.context, 'scimConnection');
  const organization: unknown =
    typeof connection === 'object' && connection !== null
      ? Reflect.get(connection, 'provisioningDomainId')
      : undefined;
  if (typeof organization === 'string') return organization;
  throw new PuniScimConnectionUnnamed({ details: { path: String(context.path) } });
}

/**
 * The plugin writes a changed address unverified; a person moved within the verified domains of the
 * directory's organization stays verified, and a move elsewhere is refused by name.
 */
export function keepScimAddressVerifiedOf({ addressChangeRefusal }: PuniScimResolver) {
  return async (
    person: { readonly email?: string | undefined; readonly emailVerified?: boolean | undefined },
    context: ScimHookContext | null,
  ) => {
    const isScimWrite = context?.path?.startsWith(creationPath) === true;
    if (!isScimWrite || person.email === undefined || person.emailVerified !== false) return;
    const organization = organizationOfScim(context);
    const refusal = await addressChangeRefusal({ organization, email: person.email });
    if (refusal !== undefined) {
      throw scimRefusalOf(
        refusal,
        refusal.error === takenAddress.error ? 'uniqueness' : 'invalidValue',
      );
    }
    // eslint-disable-next-line id-denylist -- better-auth's hooks name the row so
    return { data: { ...person, emailVerified: true } };
  };
}
