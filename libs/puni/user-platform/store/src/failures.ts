import { defineException } from 'application-exception';

export const PuniStoreConfigRefused = defineException({
  tag: 'puni/user-platform-store/StoreConfigRefused',
  message: ({ problems }: { problems: readonly string[] }) =>
    `the store's configuration is refused: ${problems.join('; ')}`,
});

export const PuniStoreUnopened = defineException({
  tag: 'puni/user-platform-store/StoreUnopened',
  message: ({ file, reason }: { file: string; reason: string }) =>
    `the store's SQLite file ${file} cannot be opened: ${reason}`,
});

export const PuniStoreClosed = defineException({
  tag: 'puni/user-platform-store/StoreClosed',
  message: ({ file }: { file: string }) => `the store of ${file} is closed`,
});

export const PuniWriteRefused = defineException({
  tag: 'puni/user-platform-store/WriteRefused',
  message: ({ through }: { through: 'database' | 'transaction' }) =>
    through === 'database'
      ? "a write or a lock was sent from inside a running transaction, but through the store's own database and so not as part of it: send it through the database the transaction's work is given"
      : 'a write or a lock was sent through a transaction by work outside the innermost one open there, whose rollback would undo it: await the nested transaction first, or write inside it',
});

export const PuniReadRefused = defineException({
  tag: 'puni/user-platform-store/ReadRefused',
  message: () =>
    "a read was sent from inside a running transaction, but through the store's own database, where it misses what the transaction wrote and takes a second connection: send it through the database the transaction's work is given",
});

export const PuniStoreUnconnected = defineException({
  tag: 'puni/user-platform-store/StoreUnconnected',
  message: ({ reason }: { reason: string }) =>
    `the store got no connection to its PostgreSQL database: ${reason}`,
});

export const PuniNestedTransactionOpen = defineException({
  tag: 'puni/user-platform-store/NestedTransactionOpen',
  message: () =>
    "a transaction's work resolved while one nested in it was still running, so it is rolled back: await every nested transaction inside the work",
});

export const PuniTransactionEnded = defineException({
  tag: 'puni/user-platform-store/TransactionEnded',
  message: ({ dialect }: { dialect: 'sqlite' | 'postgres' }) =>
    `a statement was sent through a ${dialect} transaction that has ended: await every statement inside the transaction's work`,
});

export const PuniTransactionNotCommitted = defineException({
  tag: 'puni/user-platform-store/TransactionNotCommitted',
  message: ({ answer }: { answer: string }) =>
    `PostgreSQL answered the commit with ${answer}: a statement failed and the transaction's work went on without rethrowing; run a statement that may fail in a nested transaction`,
});

export const PuniLockOutsideTransaction = defineException({
  tag: 'puni/user-platform-store/LockOutsideTransaction',
  message: ({ key }: { key: string }) =>
    `the lock ${key} was asked for outside a transaction, whose end is what releases it`,
});

export const PuniTablesNotFormatted = defineException({
  tag: 'puni/user-platform-store/TablesNotFormatted',
  message: ({ path, reason }: { path: string; reason: string }) =>
    `bun fmt refused the text generated for ${path}: ${reason}`,
});

export const PuniBetterAuthUnusable = defineException({
  tag: 'puni/user-platform-store/BetterAuthUnusable',
  message: ({ problem }: { problem: string }) =>
    `the installed better-auth cannot run a transaction of the store: ${problem}`,
});

export const PuniAuthAdapterOutsideStore = defineException({
  tag: 'puni/user-platform-store/AuthAdapterOutsideStore',
  message: () =>
    "better-auth's adapter began no transaction of this store: give the transaction runner the adapter better-auth runs on, made by the store's betterAuthDatabase, and begin no run in work left over from a transaction that has ended",
});

export const PuniStoredRowRefused = defineException({
  tag: 'puni/user-platform-store/StoredRowRefused',
  message: ({ table, problems }: { table: string; problems: readonly string[] }) =>
    `a row of the table ${table} is refused: ${problems.join('; ')}`,
});

export const PuniStoredRowMissing = defineException({
  tag: 'puni/user-platform-store/StoredRowMissing',
  message: ({ table, key }: { table: string; key: Readonly<Record<string, unknown>> }) =>
    `the table ${table} has no row of ${JSON.stringify(key)}`,
});

export const PuniMigrationsRefused = defineException({
  tag: 'puni/user-platform-store/MigrationsRefused',
  message: ({ problems }: { problems: readonly string[] }) =>
    `the store's migrations are refused: ${problems.join('; ')}`,
});

export const PuniAppliedMigrationDiffers = defineException({
  tag: 'puni/user-platform-store/AppliedMigrationDiffers',
  message: ({ name }: { name: string }) =>
    `the database has the migration ${name}, which is not the next one here or not the same: run the migrate step of the version that applied it, and change a database by a new migration, never by editing one`,
});

export const PuniRollBackOfNewerRefused = defineException({
  tag: 'puni/user-platform-store/RollBackOfNewerRefused',
  message: ({ name }: { name: string }) =>
    `roll-back is refused: the database's last migration ${name} is newer than this version, which has no down.sql for it: roll back with the version that applied it`,
});

export const PuniMigrateCommandRefused = defineException({
  tag: 'puni/user-platform-store/MigrateCommandRefused',
  message: ({ reason }: { reason: string }) =>
    `the migrate step cannot start: ${reason}; it takes roll-back or no argument, and the store's dialect, file and url from PUNI_STORE_DIALECT, PUNI_STORE_FILE and PUNI_STORE_URL`,
});

export const PuniAppendOutsideTransaction = defineException({
  tag: 'puni/user-platform-store/AppendOutsideTransaction',
  message: ({ topic }: { topic: string }) =>
    `an event of the topic ${topic} was appended outside a transaction: append it in the transaction of the change it tells of, so that it commits and rolls back with it`,
});

export const PuniCountInsideTransaction = defineException({
  tag: 'puni/user-platform-store/CountInsideTransaction',
  message: ({ key }: { key: string }) =>
    `the rate counter ${key} was written inside a transaction, whose rollback would take the count back: count before the transaction begins`,
});

export const PuniFeedTopicUnnamed = defineException({
  tag: 'puni/user-platform-store/FeedTopicUnnamed',
  message: ({ organization, problem }: { organization: string; problem: string }) =>
    `the change of the organization ${organization} tells no topic of the feed: ${problem}`,
});
