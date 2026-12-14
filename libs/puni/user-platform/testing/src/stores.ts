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
 * Sends `count` of `read` together, again and again until the pool behind them has that many open
 * connections, whichever process holds it: the server tells through how many they reached it. It
 * counts every client's, so nothing else may query the database meanwhile; a vacuum may run.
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
 * An empty migrated store of `dialect`, until `close`. On PostgreSQL it is the database
 * `PUNI_TEST_POSTGRES_URL` names, which a test so has to itself. An app run as its own process
 * opens the same store by `storeConfig`. The repositories write as auth does but for its secrets
 * wrapper, so a column that holds a secret is not written through them.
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
     * A test of two requests at once calls it first, with a read of the process that answers them:
     * while the second waits for its connection to open, the first may end, which hides a missing
     * guard. SQLite has no connections to open.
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
