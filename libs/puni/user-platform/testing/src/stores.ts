import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DiBag } from 'di-bag';
import { Client } from 'pg';
import type { BetterAuthOptions, DBAdapter } from 'better-auth';
import { emptyPostgresSchema } from '@puni-monorepo/shared-testing';
import {
  authSchemaOptions,
  migrateUserPlatformStore,
  type readStoreConfig,
  storeModule,
  storeRepositoryModule,
} from '@puni-monorepo/user-platform-store';
import { PuniConnectionsNotOpened, PuniTestDatabaseUnnamed } from './failures';

type StoreConfig = ReturnType<typeof readStoreConfig>;

function openContainer(storeConfig: StoreConfig) {
  const schemaOptions = authSchemaOptions({ scimCredentialHashSecret: randomUUID() });
  return DiBag.createBuilder()
    .withInstalledModules([storeModule, storeRepositoryModule])
    .withServices({
      storeConfig: DiBag.providerWithLifetime({
        provider: () => storeConfig,
        lifetime: 'singleton:one-per-container-tree',
      }),
      authAdapter: DiBag.providerWithLifetime({
        provider: ({
          betterAuthDatabase,
        }: {
          betterAuthDatabase: (options: BetterAuthOptions) => DBAdapter;
        }) => betterAuthDatabase(schemaOptions),
        lifetime: 'singleton:one-per-container-tree',
      }),
    })
    .buildContainer();
}

/** How often the reads are sent again while some of them share a connection. */
const readRounds = 20;

/**
 * Sends `count` reads together until the pool behind them, any process's, has that many open
 * connections (by server count of all clients: no other queries meanwhile; vacuum may run).
 */
async function openConnections(
  url: string,
  { count, read }: { readonly count: number; readonly read: () => Promise<unknown> },
): Promise<void> {
  const observer = new Client({ connectionString: url });
  await observer.connect();
  try {
    const clock = await observer.query<{ now: string }>('select clock_timestamp()::text as now');
    let opened = 0;
    for (let round = 0; round < readRounds && opened < count; round += 1) {
      await Promise.all(Array.from({ length: count }, read));
      const reached = await observer.query<{ opened: number }>(
        `select count(*)::int as opened from pg_stat_activity
         where datname = current_database() and pid <> pg_backend_pid() and query_start >= $1
           and backend_type = 'client backend'`,
        [clock.rows[0]?.now],
      );
      opened = reached.rows[0]?.opened ?? 0;
    }
    if (opened < count) {
      throw new PuniConnectionsNotOpened({ details: { asked: count, opened } });
    }
  } finally {
    await observer.end();
  }
}

/** An empty migrated store: a file of its own, or the emptied database the tests are given. */
async function makeEmptyStore(dialect: 'sqlite' | 'postgres') {
  if (dialect === 'sqlite') {
    const directory = mkdtempSync(join(tmpdir(), 'puni-user-platform-'));
    const storeConfig: StoreConfig = { dialect, file: join(directory, 'store.sqlite') };
    await migrateUserPlatformStore({ storeConfig });
    const remove = () => {
      rmSync(directory, { recursive: true });
    };
    return { storeConfig, remove };
  }
  const url = process.env['PUNI_TEST_POSTGRES_URL'];
  if (url === undefined || url === '') throw new PuniTestDatabaseUnnamed({ details: {} });
  const storeConfig: StoreConfig = { dialect, url };
  await emptyPostgresSchema({
    url,
    schema: 'puni_auth',
    kind: 'migrated',
    make: async (client) => {
      await client.query('drop table if exists drizzle.puni_auth_migration');
      await migrateUserPlatformStore({ storeConfig });
    },
  });
  return { storeConfig, remove: () => undefined };
}

/**
 * An empty migrated `dialect` store until `close`; on PostgreSQL the database
 * `PUNI_TEST_POSTGRES_URL` names, the test's alone. A separate app process opens it by
 * `storeConfig`. Repositories write as auth does minus its secrets wrapper: no secret columns.
 */
export async function openTestStore(dialect: 'sqlite' | 'postgres') {
  const { storeConfig, remove } = await makeEmptyStore(dialect);
  const container = openContainer(storeConfig);
  return {
    storeConfig,
    transactions: container.resolve('storeTransactions'),
    locks: container.resolve('storeLocks'),
    betterAuthDatabase: container.resolve('betterAuthDatabase'),
    transactionRunner: container.resolve('transactionRunner'),
    people: container.resolve('people'),
    organizations: container.resolve('organizations'),
    memberships: container.resolve('memberships'),
    domainClaims: container.resolve('domainClaims'),
    joinPolicies: container.resolve('joinPolicies'),
    agents: container.resolve('agents'),
    grants: container.resolve('grants'),
    /**
     * Call first in two-request tests, with a read of their process: while the second awaits a
     * connection, the first may end, hiding a missing guard. SQLite has none to open.
     */
    async openConnections(asked: {
      readonly count: number;
      readonly read: () => Promise<unknown>;
    }) {
      if (storeConfig.dialect === 'postgres') await openConnections(storeConfig.url, asked);
    },
    async close(): Promise<void> {
      await container.close();
      remove();
    },
  };
}
