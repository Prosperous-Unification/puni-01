import { randomUUID } from 'node:crypto';
import { type } from 'arktype';
import type { DBAdapter } from 'better-auth';
import type {
  PuniDeviceExtension,
  PuniDeviceExtensionRepository,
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
