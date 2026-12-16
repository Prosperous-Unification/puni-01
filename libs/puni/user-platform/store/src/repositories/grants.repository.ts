import { type } from 'arktype';
import { type DBAdapter, getCurrentAdapter } from 'better-auth';
import {
  type PuniAgent,
  type PuniGrant,
  type PuniGrantId,
  type PuniTarget,
  targetOf,
} from '@puni-monorepo/user-platform-domain';
import type {
  PuniAgentRepository,
  PuniConsentedGrantRepository,
  PuniEndedDelegationRepository,
  PuniGrantRepository,
  PuniGrantUseRepository,
  PuniOrganizationGrantRepository,
  PuniSelfGrantEndRepository,
  PuniSelfGrantHistoryRepository,
  PuniTransactionRunner,
} from '@puni-monorepo/user-platform-ports';
import { PuniStoredRowMissing } from '../failures';
import { optionalText, storedTableOf } from './stored-table';

const grantId = type('string').narrow(
  (id, context): id is PuniGrantId => id.startsWith('grant_') || context.mustBe('a grant id'),
);
export const storedTargets = type('string[]').narrow(
  (texts, context): texts is PuniTarget[] =>
    texts.every((text) => targetOf(text).problem === undefined) || context.mustBe('targets'),
);

const grantRow = type({
  '+': 'delete',
  id: grantId,
  kind: 'string',
  organization: 'string',
  person: 'string',
  session: optionalText,
  agent: optionalText,
  client: optionalText,
  ssoConnection: optionalText,
  scopes: 'string[]',
  targets: storedTargets,
  audience: 'string',
  parent: type('null')
    .pipe(() => undefined)
    .or(grantId),
  depth: 'number',
  authorizedBy: type("'consent' | 'device' | 'exchange' | null").pipe((by) => by ?? undefined),
  asThemself: 'boolean',
  consentReference: optionalText,
  version: 'number',
  expiresAt: 'Date',
  idleUntil: 'Date',
  state: "'active' | 'revoked'",
});

const useRow = type({
  '+': 'delete',
  createdAt: 'Date',
  lastUsedAt: 'Date | null',
  idleUntil: 'Date',
});
const lastUseOf = ({ createdAt, lastUsedAt }: typeof useRow.infer) => lastUsedAt ?? createdAt;

const consentRow = type({ '+': 'delete', id: 'string' });

/** Lists every column, so that one a change of `PuniGrant` adds is not left out unnoticed. */
function grantColumnsOf(grant: PuniGrant) {
  return {
    kind: grant.kind,
    organization: grant.organization,
    person: grant.person,
    session: grant.session,
    agent: grant.agent,
    client: grant.client,
    ssoConnection: grant.ssoConnection,
    scopes: grant.scopes,
    targets: grant.targets,
    audience: grant.audience,
    parent: grant.parent,
    depth: grant.depth,
    authorizedBy: grant.authorizedBy,
    asThemself: grant.asThemself,
    consentReference: grant.consentReference,
    expiresAt: grant.expiresAt,
    idleUntil: grant.idleUntil,
    state: grant.state,
  } satisfies Record<Exclude<keyof PuniGrant, 'id' | 'version'>, unknown>;
}

/**
 * Grants, by an organization too, with the conditional writes of their last use and lapse and of a
 * self grant's end, the last use of a session's self grants in an organization, and the active
 * delegations past their end.
 */
export function createGrantRepository({
  authAdapter,
}: {
  readonly authAdapter: DBAdapter;
}): PuniGrantRepository &
  PuniOrganizationGrantRepository &
  PuniGrantUseRepository &
  PuniEndedDelegationRepository &
  PuniSelfGrantHistoryRepository &
  PuniSelfGrantEndRepository {
  const grants = storedTableOf({ authAdapter, table: 'grant', readRow: grantRow });
  const uses = storedTableOf({ authAdapter, table: 'grant', readRow: useRow });
  // oauth-provider's consent row of a delegation lives as long as the delegation does.
  const consents = storedTableOf({ authAdapter, table: 'oauthConsent', readRow: consentRow });
  const removeConsentOf = async (reference: string | undefined) => {
    if (reference !== undefined) await consents.remove({ referenceId: reference });
  };
  const byId = (id: PuniGrantId): Promise<PuniGrant | undefined> => grants.find({ id });
  return {
    add(grant) {
      const createdAt = new Date();
      // Its making is its first use.
      return grants.add({
        id: grant.id,
        version: grant.version,
        createdAt,
        lastUsedAt: createdAt,
        ...grantColumnsOf(grant),
      });
    },
    byId,
    async ancestorsOf(id) {
      const grant = await byId(id);
      const ancestors: PuniGrant[] = [];
      let parent = grant?.parent;
      // The depth ends a chain that stored rows close to a circle; the domain refuses one cut short.
      while (parent !== undefined && ancestors.length < (grant?.depth ?? 0)) {
        const ancestor = await byId(parent);
        if (ancestor === undefined) break;
        ancestors.push(ancestor);
        ({ parent } = ancestor);
      }
      return ancestors;
    },
    activeOfPerson: (person) => grants.list({ person, state: 'active' }),
    activeOfOrganization: (organization) => grants.list({ organization, state: 'active' }),
    activeSelfGrantOf: ({ session, organization }) =>
      grants.find({ kind: 'self', session, organization, state: 'active' }),
    activeChildrenOf: (parents) => grants.list({ parent: parents, state: 'active' }),
    async replace(grant) {
      const replaced = await grants.replaceVersion(grant.id, grant.version, grantColumnsOf(grant));
      if (replaced === 'replaced' && grant.state === 'revoked') {
        await removeConsentOf(grant.consentReference);
      }
      return replaced;
    },
    async useOf(id) {
      const row = await uses.find({ id });
      return row && { madeAt: row.createdAt, lastUsedAt: lastUseOf(row) };
    },
    async lastSelfGrantUseOf({ session, organization }) {
      const rows = await uses.list({ kind: 'self', session, organization });
      const latest = rows.toSorted((one, other) => +lastUseOf(other) - +lastUseOf(one))[0];
      return latest && { at: lastUseOf(latest), idleUntil: latest.idleUntil };
    },
    async recordUse({ id, at, idleUntil, expiresAt }) {
      const adapter = await getCurrentAdapter(authAdapter);
      const used = await adapter.updateMany({
        model: 'grant',
        where: [
          { field: 'id', value: id },
          { field: 'state', value: 'active' },
          { field: 'expiresAt', operator: 'gt', value: at },
          { field: 'idleUntil', operator: 'gt', value: at },
          { field: 'lastUsedAt', value: null, connector: 'OR' },
          { field: 'lastUsedAt', operator: 'lte', value: at, connector: 'OR' },
        ],
        update: {
          lastUsedAt: at,
          ...(idleUntil === undefined ? {} : { idleUntil }),
          ...(expiresAt === undefined ? {} : { expiresAt }),
        },
      });
      if (used > 0) return 'recorded';
      // No row matched: a later use passed this one, or the grant is not live at `at`.
      const grant = await byId(id);
      const lastUse = (await uses.find({ id }))?.lastUsedAt ?? at;
      const isLive = grant?.state === 'active' && grant.expiresAt > at && grant.idleUntil > at;
      return isLive && lastUse > at ? 'recorded' : 'idle';
    },
    async lapse({ id, at, unusedSince }) {
      const adapter = await getCurrentAdapter(authAdapter);
      const lapsed = await adapter.incrementOne<unknown>({
        model: 'grant',
        where: [
          { field: 'id', value: id },
          { field: 'state', value: 'active' },
          { field: 'idleUntil', operator: 'lte', value: at, connector: 'OR' },
          { field: 'lastUsedAt', operator: 'lte', value: unusedSince, connector: 'OR' },
        ],
        increment: { version: 1 },
        set: { state: 'revoked' },
      });
      if (lapsed === null) return 'live';
      await removeConsentOf((await byId(id))?.consentReference);
      return 'lapsed';
    },
    activeDelegationsEndedBy: (at) =>
      grants.listWhere([
        { field: 'kind', value: 'delegation' },
        { field: 'state', value: 'active' },
        { field: 'expiresAt', operator: 'lte', value: at },
      ]),
    async endSelfGrant({ id, at }) {
      const adapter = await getCurrentAdapter(authAdapter);
      await adapter.incrementOne<unknown>({
        model: 'grant',
        where: [
          { field: 'id', value: id },
          { field: 'state', value: 'active' },
        ],
        increment: { version: 1 },
        set: { state: 'revoked', expiresAt: at, idleUntil: at },
      });
    },
  };
}

/** A grant made from a consent carries its reference, which the consent's code names. */
export function createConsentedGrantRepository({
  authAdapter,
}: {
  readonly authAdapter: DBAdapter;
}): PuniConsentedGrantRepository {
  const grants = storedTableOf({ authAdapter, table: 'grant', readRow: grantRow });
  return { byConsentReference: (reference) => grants.find({ consentReference: reference }) };
}

const agentRow = type({
  '+': 'delete',
  id: 'string',
  name: 'string',
  organization: 'string',
  owner: optionalText,
  blueprint: optionalText,
  implicitPerson: optionalText,
  implicitClient: optionalText,
});
const principalRow = type({ id: 'string', kind: "'ai_agent'" });

/** An agent's kind is in the row of `principal` that has its id. */
export function createAgentRepository({
  authAdapter,
  transactionRunner,
}: {
  readonly authAdapter: DBAdapter;
  readonly transactionRunner: PuniTransactionRunner;
}): PuniAgentRepository {
  const agents = storedTableOf({ authAdapter, table: 'agent', readRow: agentRow });
  const principals = storedTableOf({ authAdapter, table: 'principal', readRow: principalRow });
  const withKinds = async (
    rows: readonly (typeof agentRow.infer)[],
  ): Promise<readonly PuniAgent[]> => {
    if (rows.length === 0) return [];
    const ids = rows.map(({ id }) => id);
    const kinds = new Map((await principals.list({ id: ids })).map(({ id, kind }) => [id, kind]));
    return rows.map(({ implicitPerson: person, implicitClient: client, ...row }) => {
      const kind = kinds.get(row.id);
      if (kind === undefined) {
        throw new PuniStoredRowMissing({ details: { table: 'principal', key: { id: row.id } } });
      }
      const implicitFor =
        person === undefined || client === undefined ? undefined : { person, client };
      return { ...row, kind, implicitFor };
    });
  };
  return {
    add: ({ id, kind, name, organization, owner, blueprint, implicitFor }) =>
      transactionRunner.run(async () => {
        await principals.add({ id, kind });
        await agents.add({
          id,
          name,
          organization,
          owner,
          blueprint,
          implicitPerson: implicitFor?.person,
          implicitClient: implicitFor?.client,
        });
      }),
    async byId(id) {
      const row = await agents.find({ id });
      return row === undefined ? undefined : (await withKinds([row]))[0];
    },
    ownedBy: async ({ person, organization }) =>
      withKinds(await agents.list({ owner: person, organization })),
    async implicitOf({ person, client, organization }) {
      const row = await agents.find({
        implicitPerson: person,
        implicitClient: client,
        organization,
      });
      return row === undefined ? undefined : (await withKinds([row]))[0];
    },
  };
}
