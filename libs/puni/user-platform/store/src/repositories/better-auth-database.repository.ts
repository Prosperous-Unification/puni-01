import { drizzleAdapter } from '@better-auth/drizzle-adapter';
import type { BetterAuthOptions, DBAdapter } from 'better-auth';
import type { PuniPostgresDatabase } from '../postgres-transaction.repository';
import type { PuniStoreTransactions } from '../running-transaction';
import type { PuniSqliteDatabase } from '../sqlite-transaction.repository';
import * as postgresTables from '../tables/postgres';
import * as sqliteTables from '../tables/sqlite';
import { appendingQueuedEvents } from './transaction-runner.repository';

/**
 * The `database` option of better-auth: its adapter over the store, whose transactions it starts,
 * each of which appends the feed events queued in it last.
 */
export function betterAuthDatabaseOf({
  storeTransactions: { dialect, database },
}: {
  readonly storeTransactions: Pick<
    PuniStoreTransactions<'sqlite' | 'postgres', PuniSqliteDatabase | PuniPostgresDatabase>,
    'dialect' | 'database'
  >;
}): (options: BetterAuthOptions) => DBAdapter {
  const adapterOf = drizzleAdapter(
    database,
    dialect === 'sqlite'
      ? { provider: 'sqlite', schema: sqliteTables, transaction: true }
      : { provider: 'pg', schema: postgresTables, transaction: true },
  );
  return (options) => appendingQueuedEvents(adapterOf(options));
}
