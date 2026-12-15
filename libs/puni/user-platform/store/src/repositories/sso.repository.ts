import { acquireActiveSCIMUserLink } from '@better-auth/scim';
import { type } from 'arktype';
import { type DBAdapter, getCurrentAdapter } from 'better-auth';
import { isAPIError } from 'better-auth/api';
import type {
  PuniLinkedIdentityRepository,
  PuniLinkIntentRepository,
  PuniScimLinkRepository,
  PuniSessionRepository,
  PuniSsoConnectionRepository,
} from '@puni-monorepo/user-platform-ports';
import { optionalText, storedTableOf } from './stored-table';

interface AuthStorage {
  readonly authAdapter: DBAdapter;
}

const connectionRow = type({
  '+': 'delete',
  providerId: 'string',
  organizationId: 'string',
  externalIdClaim: optionalText,
  scimConnection: optionalText,
});
const accountRow = type({ userId: 'string' });
const sessionRow = type({
  id: 'string',
  userId: 'string',
  expiresAt: 'Date',
  ssoConnection: optionalText,
});
const intentRow = type({
  '+': 'delete',
  id: 'string',
  person: 'string',
  session: optionalText,
  connection: 'string',
  authnRequestId: optionalText,
  createdAt: 'Date',
  expiresAt: 'Date',
});

/** A connection's id is better-auth's `providerId`, which accounts and callback URLs name. */
export function createSsoConnectionRepository({
  authAdapter,
}: AuthStorage): PuniSsoConnectionRepository {
  const connections = storedTableOf({
    authAdapter,
    table: 'ssoProvider',
    readRow: connectionRow,
  });
  return {
    async byId(id) {
      const row = await connections.find({ providerId: id });
      if (row === undefined) return undefined;
      const { providerId, organizationId: organization, externalIdClaim, scimConnection } = row;
      return { id: providerId, organization, externalIdClaim, scimConnection };
    },
    idsOfOrganization: async (organization) =>
      (await connections.list({ organizationId: organization }))
        .map(({ providerId }) => providerId)
        .sort(),
    countOfPerson: async (person) => (await connections.list({ userId: person })).length,
    // It changes nothing, but holds the row, which the SSO plugin takes by the same update.
    lock: (id) => connections.replace({ providerId: id }, { providerId: id }),
    remove: (id) => connections.remove({ providerId: id }),
    markDomainVerified: (id) => connections.replace({ providerId: id }, { domainVerified: true }),
    async markDomainVerifiedAt({ organization, domain }) {
      const key = { organizationId: organization, domain };
      await connections.replaceMatching(key, { domainVerified: true });
    },
    async markDomainUnverifiedAt({ organization, domain }) {
      const key = { organizationId: organization, domain };
      await connections.replaceMatching(key, { domainVerified: false });
    },
  };
}

export function createLinkedIdentityRepository({
  authAdapter,
}: AuthStorage): PuniLinkedIdentityRepository {
  const accounts = storedTableOf({ authAdapter, table: 'account', readRow: accountRow });
  return {
    personOf: async ({ connection, subject }) =>
      (await accounts.find({ providerId: connection, accountId: subject }))?.userId,
  };
}

export function createScimLinkRepository({ authAdapter }: AuthStorage): PuniScimLinkRepository {
  return {
    async acquire({ scimConnection: connectionId, externalId }) {
      const database = await getCurrentAdapter(authAdapter);
      try {
        const link = await acquireActiveSCIMUserLink({ connectionId, externalId }, { database });
        return link === null
          ? { outcome: 'missing' }
          : { outcome: 'acquired', person: link.userId };
      } catch (cause) {
        // The plugin says in no other way that a SCIM request came in between.
        if (isAPIError(cause) && cause.status === 'CONFLICT') return { outcome: 'changed' };
        throw cause;
      }
    },
  };
}

export function createSessionRepository({ authAdapter }: AuthStorage): PuniSessionRepository {
  const sessions = storedTableOf({ authAdapter, table: 'session', readRow: sessionRow });
  return {
    async byId(id) {
      const row = await sessions.find({ id });
      if (row === undefined) return undefined;
      const { userId: person, expiresAt, ssoConnection } = row;
      return { id: row.id, person, expiresAt, ssoConnection };
    },
  };
}

export function createLinkIntentRepository({ authAdapter }: AuthStorage): PuniLinkIntentRepository {
  const table = 'link_intent';
  const intents = storedTableOf({ authAdapter, table, readRow: intentRow });
  return {
    add: ({ authnRequest, ...intent }) => intents.add({ ...intent, authnRequestId: authnRequest }),
    async byId(id) {
      const row = await intents.find({ id });
      if (row === undefined) return undefined;
      const { authnRequestId: authnRequest, ...intent } = row;
      return { ...intent, authnRequest };
    },
    remove: (id) => intents.remove({ id }),
    async recordAuthnRequest({ id, authnRequest }) {
      const adapter = await getCurrentAdapter(authAdapter);
      const where = [{ field: 'id', value: id }];
      const update = { authnRequestId: authnRequest };
      const changed = await adapter.updateMany({ model: table, where, update });
      return changed === 1 ? 'recorded' : 'ended';
    },
    async spend({ id, connection, now }) {
      const adapter = await getCurrentAdapter(authAdapter);
      const removed = await adapter.deleteMany({
        model: table,
        where: [
          { field: 'id', value: id },
          { field: 'connection', value: connection },
          { field: 'expiresAt', operator: 'gt', value: now },
        ],
      });
      return removed === 1 ? 'spent' : 'ended';
    },
  };
}
