import { scim, type SCIMOptions } from '@better-auth/scim';
import { APIError, type BetterAuthPlugin } from 'better-auth';
import { createAuthMiddleware, isAPIError } from 'better-auth/api';
import type { PuniNamedErrorBody } from '@puni-monorepo/user-platform-contracts';
import type { PuniScimResolution } from '@puni-monorepo/user-platform-domain';
import { type PuniScimUser, takenAddress } from '@puni-monorepo/user-platform-identity';
import { refusalOf } from './named-refusal';

export interface PuniScimResolver {
  readonly resolveScimUser: (user: PuniScimUser) => Promise<PuniScimResolution>;
  /** Why the running transaction may create no account with this address. */
  readonly takenAddressRefusal: (email: string) => Promise<PuniNamedErrorBody | undefined>;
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

/** The plugin of the store's schema, with its `schema` as that has it, asking auth whom a user is. */
export function scimPluginOf<Schema extends BetterAuthPlugin['schema']>(
  { options, schema }: { readonly options: SCIMOptions; readonly schema: Schema },
  { resolveScimUser }: PuniScimResolver,
) {
  const plugin = scim({
    ...options,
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
          case 'refused': {
            const { error, reason } = resolution;
            throw scimRefusalOf(
              { error, error_description: reason },
              error === 'scim-account-not-member' ? 'uniqueness' : 'invalidValue',
            );
          }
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
