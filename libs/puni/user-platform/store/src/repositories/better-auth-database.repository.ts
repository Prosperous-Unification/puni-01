import { drizzleAdapter } from '@better-auth/drizzle-adapter';
import type { BetterAuthOptions, DBAdapter } from 'better-auth';
import type { PuniPostgresDatabase } from '../postgres-transaction.repository';
import type { PuniStoreTransactions } from '../running-transaction';
import type { PuniSqliteDatabase } from '../sqlite-transaction.repository';
import * as postgresTables from '../tables/postgres';
import * as sqliteTables from '../tables/sqlite';

/** The `database` option of better-auth: its adapter over the store, whose transactions it starts. */
export function betterAuthDatabaseOf({
  storeTransactions: { dialect, database },
}: {
  readonly storeTransactions: Pick<
    PuniStoreTransactions<'sqlite' | 'postgres', PuniSqliteDatabase | PuniPostgresDatabase>,
    'dialect' | 'database'
  >;
}): (options: BetterAuthOptions) => DBAdapter {
  return drizzleAdapter(
    database,
    dialect === 'sqlite'
      ? { provider: 'sqlite', schema: sqliteTables, transaction: true }
      : { provider: 'pg', schema: postgresTables, transaction: true },
  );
}
