import { randomUUID } from 'node:crypto';
import { type } from 'arktype';
import type { DBAdapter } from 'better-auth';
import type {
  PuniDeviceExtension,
  PuniDeviceExtensionRepository,
  PuniDeviceRequestCodeRepository,
  PuniStoredDeviceCode,
  PuniDpopProofRepository,
  PuniDpopProofUse,
  PuniTransactionRunner,
} from '@puni-monorepo/user-platform-ports';
import type { PuniPostgresDatabase } from '../postgres-transaction.repository';
import type { PuniStoreTransactions } from '../running-transaction';
import type { PuniSqliteDatabase } from '../sqlite-transaction.repository';
import { dpop_proof as postgresProofs } from '../tables/postgres';
import { dpop_proof as sqliteProofs } from '../tables/sqlite';
import { storedTargets } from './grants.repository';
import { optionalText, storedTableOf } from './stored-table';

const extensionRow = type({
  '+': 'delete',
  agent: optionalText,
  newAgentName: optionalText,
  organization: optionalText,
  scopes: 'string[]',
  targets: storedTargets,
  lifetimeSeconds: 'number',
  hostName: optionalText,
  dpopJkt: optionalText,
  approvingSession: optionalText,
});

export function createDeviceExtensionRepository({
  authAdapter,
}: {
  readonly authAdapter: DBAdapter;
}): PuniDeviceExtensionRepository {
  const extensions = storedTableOf({
    authAdapter,
    table: 'device_extension',
    readRow: extensionRow,
  });
  return {
    add: (deviceCode, extension: PuniDeviceExtension) =>
      extensions.add({ id: randomUUID(), deviceCode, ...extension }),
    // The secrets wrapper takes a text that starts with its hash mark for the hash it is.
    ofStoredCode: (storedCode) => extensions.find({ deviceCode: storedCode }),
    recordApproval: (storedCode, approval) =>
      extensions.replace({ deviceCode: storedCode }, approval),
  };
}

const requestCodeRow = type({
  '+': 'delete',
  id: 'string',
  // The secrets wrapper hashes the code as the row is written, and reads back the hash.
  deviceCode: type('string').narrow(
    (text, context): text is PuniStoredDeviceCode => text !== '' || context.mustBe('a stored hash'),
  ),
  status: "'pending' | 'approved' | 'denied'",
  userId: optionalText,
  oauthClientId: optionalText,
  scope: optionalText,
  expiresAt: 'Date',
});

/** The device plugin's own normalization of a code of its default alphabet, as people type it. */
const normalizedUserCodeOf = (userCode: string) =>
  userCode.replace(/[^a-zA-Z0-9]/gu, '').toUpperCase();

/** The device plugin's rows, read and decided through the current adapter, unlike its routes. */
export function createDeviceRequestCodeRepository({
  authAdapter,
}: {
  readonly authAdapter: DBAdapter;
}): PuniDeviceRequestCodeRepository {
  const codes = storedTableOf({ authAdapter, table: 'deviceCode', readRow: requestCodeRow });
  const find = async (userCode: string) => {
    const normalized = normalizedUserCodeOf(userCode);
    const exact = await codes.find({ userCode });
    return exact ?? (normalized === userCode ? undefined : codes.find({ userCode: normalized }));
  };
  return {
    async byUserCode(userCode) {
      const row = await find(userCode);
      if (row === undefined) return undefined;
      return {
        id: row.id,
        storedCode: row.deviceCode,
        status: row.status,
        person: row.userId,
        client: row.oauthClientId,
        scopes: row.scope?.split(/\s+/u).filter((scope) => scope !== '') ?? [],
        expiresAt: row.expiresAt,
      };
    },
    async decide({ id, person, status }) {
      const changed = await codes.replaceMatching(
        { id, status: 'pending' },
        { status, userId: person },
      );
      return changed === 1 ? 'decided' : 'decided-already';
    },
  };
}

export function createDpopProofRepository({
  storeTransactions,
  transactionRunner,
}: {
  readonly storeTransactions:
    | PuniStoreTransactions<'sqlite', PuniSqliteDatabase>
    | PuniStoreTransactions<'postgres', PuniPostgresDatabase>;
  readonly transactionRunner: PuniTransactionRunner;
}): PuniDpopProofRepository {
  // A refused duplicate would end the transaction on PostgreSQL; this insert waits for the other.
  const insertedRows = (use: PuniDpopProofUse) => {
    const row = { id: randomUUID(), ...use };
    if (storeTransactions.dialect === 'sqlite') {
      return storeTransactions.run((database) =>
        database
          .insert(sqliteProofs)
          .values(row)
          .onConflictDoNothing({ target: [sqliteProofs.keyThumbprint, sqliteProofs.proofId] })
          .returning({ id: sqliteProofs.id }),
      );
    }
    return storeTransactions.run((database) =>
      database
        .insert(postgresProofs)
        .values(row)
        .onConflictDoNothing({ target: [postgresProofs.keyThumbprint, postgresProofs.proofId] })
        .returning({ id: postgresProofs.id }),
    );
  };
  const recordUse: PuniDpopProofRepository['recordUse'] = async (use) => {
    if (storeTransactions.runningTransaction() === undefined) {
      return transactionRunner.run(() => recordUse(use));
    }
    return (await insertedRows(use)).length === 1 ? 'first-use' : 'replay';
  };
  return { recordUse };
}
