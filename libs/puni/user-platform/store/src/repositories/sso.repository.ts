import { type } from 'arktype';
import { type DBAdapter, getCurrentAdapter } from 'better-auth';
import type {
  PuniLinkedIdentityRepository,
  PuniLinkIntentRepository,
  PuniSessionRepository,
  PuniSsoConnectionRepository,
} from '@puni-monorepo/user-platform-ports';
import { optionalText, storedTableOf } from './stored-table';

interface AuthStorage {
  readonly authAdapter: DBAdapter;
}

const connectionRow = type({ providerId: 'string', organizationId: 'string' });
const accountRow = type({ userId: 'string' });
const sessionRow = type({ id: 'string', userId: 'string', expiresAt: 'Date' });
const intentRow = type({
  '+': 'delete',
  id: 'string',
  person: 'string',
  session: optionalText,
  connection: 'string',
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
      return row && { id: row.providerId, organization: row.organizationId };
    },
    // It changes nothing, but holds the row, which the SSO plugin takes by the same update.
    lock: (id) => connections.replace({ providerId: id }, { providerId: id }),
    remove: (id) => connections.remove({ providerId: id }),
    markDomainVerified: (id) => connections.replace({ providerId: id }, { domainVerified: true }),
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

export function createSessionRepository({ authAdapter }: AuthStorage): PuniSessionRepository {
  const sessions = storedTableOf({ authAdapter, table: 'session', readRow: sessionRow });
  return {
    async byId(id) {
      const row = await sessions.find({ id });
      return row && { id: row.id, person: row.userId, expiresAt: row.expiresAt };
    },
  };
}

export function createLinkIntentRepository({ authAdapter }: AuthStorage): PuniLinkIntentRepository {
  const table = 'link_intent';
  const intents = storedTableOf({ authAdapter, table, readRow: intentRow });
  return {
    add: ({ id, person, session, connection, createdAt, expiresAt }) =>
      intents.add({ id, person, session, connection, createdAt, expiresAt }),
    byId: (id) => intents.find({ id }),
    remove: (id) => intents.remove({ id }),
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
