import { onTestFinished } from 'bun:test';
import type { DBAdapter } from 'better-auth';
import { DiBag } from 'di-bag';
import { sql } from 'drizzle-orm';
import { emptyPostgresSchema } from '@puni-monorepo/shared-testing';
import { authSchemaOptions } from '../auth-schema';
import type { PuniStoreConfig } from '../contract';
import { storeModule, storeRepositoryModule } from '../index';
import { migrateUserPlatformStore } from '../migrate.repository';
import { createStorePath } from '../stores.test-host';

/** The configuration of a migrated store with no row in it. */
async function makeEmptyStore(dialect: 'sqlite' | 'postgres'): Promise<PuniStoreConfig> {
  if (dialect === 'sqlite') {
    const storeConfig = { dialect, file: createStorePath() };
    await migrateUserPlatformStore({ storeConfig });
    return storeConfig;
  }
  const url = process.env['PUNI_TEST_POSTGRES_URL'];
  if (url === undefined) throw new Error('PUNI_TEST_POSTGRES_URL names no database to test on');
  const storeConfig = { dialect, url };
  await emptyPostgresSchema({
    url,
    schema: 'puni_auth',
    kind: 'migrated',
    make: async (client) => {
      await client.query('drop table if exists drizzle.puni_auth_migration');
      await migrateUserPlatformStore({ storeConfig });
    },
  });
  return storeConfig;
}

export const testSchemaOptions = authSchemaOptions({ scimCredentialHashSecret: 'x'.repeat(32) });

/**
 * An empty migrated store of `dialect` for the running test, composed as its host does it, with
 * better-auth on the adapter `wrapAdapter` returns.
 */
export async function openComposedStore(
  dialect: 'sqlite' | 'postgres',
  wrapAdapter: (adapter: DBAdapter) => DBAdapter = (adapter) => adapter,
) {
  const closings: (() => Promise<void>)[] = [];
  // Asked for before the store's directory, which is removed after it then.
  onTestFinished(async () => {
    for (const close of closings) await close();
  });
  const storeConfig = await makeEmptyStore(dialect);
  const container = DiBag.createBuilder()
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
          betterAuthDatabase: (options: typeof testSchemaOptions) => DBAdapter;
        }) => wrapAdapter(betterAuthDatabase(testSchemaOptions)),
        lifetime: 'singleton:one-per-container-tree',
      }),
    })
    .buildContainer();
  closings.push(() => container.close());

  const transactions = container.resolve('storeTransactions');
  /** Rows as the database returns them, read past better-auth's adapter and any wrapper of it. */
  const readRaw = async (
    table: 'agent' | 'organization' | 'refresh_token' | 'rateLimit',
    column: string,
  ): Promise<unknown[]> => {
    const name = sql.identifier(column);
    if (transactions.dialect === 'sqlite') {
      const from = sql.identifier(table);
      const rows = await transactions.database.values(sql`select ${name} from ${from} order by 1`);
      return rows.flat();
    }
    const { rows } = await transactions.database.execute(
      sql`select ${name} from puni_auth.${sql.identifier(table)} order by 1`,
    );
    return rows.map((row) => row[column]);
  };
  return {
    transactions,
    readRaw,
    authAdapter: container.resolve('authAdapter'),
    locks: container.resolve('storeLocks'),
    transactionRunner: container.resolve('transactionRunner'),
    people: container.resolve('people'),
    organizations: container.resolve('organizations'),
    memberships: container.resolve('memberships'),
    invitations: container.resolve('invitations'),
    domainClaims: container.resolve('domainClaims'),
    joinPolicies: container.resolve('joinPolicies'),
    joinRequests: container.resolve('joinRequests'),
    agents: container.resolve('agents'),
    grants: container.resolve('grants'),
    consentedGrants: container.resolve('consentedGrants'),
    clientOrigins: container.resolve('clientOrigins'),
    dcrSettings: container.resolve('dcrSettings'),
    refreshTokens: container.resolve('refreshTokens'),
    sessions: container.resolve('sessions'),
    ssoConnections: container.resolve('ssoConnections'),
    linkedIdentities: container.resolve('linkedIdentities'),
    idpCertificates: container.resolve('idpCertificates'),
    scimLinks: container.resolve('scimLinks'),
    linkIntents: container.resolve('linkIntents'),
    signInCounter: container.resolve('signInCounter'),
    rateCounter: container.resolve('rateCounter'),
    waysIn: container.resolve('waysIn'),
    rolloutSettings: container.resolve('rolloutSettings'),
    eventFeed: container.resolve('eventFeed'),
    feedEvents: container.resolve('feedEvents'),
    /** Has the pool open `count` connections; SQLite needs none. */
    openConnections: async (count: number): Promise<void> => {
      if (transactions.dialect === 'sqlite') return;
      const { database } = transactions;
      const answers = await Promise.all(
        Array.from({ length: count }, () =>
          database.execute<{ pid: number }>(sql`select pg_backend_pid() as pid`),
        ),
      );
      const opened = new Set(answers.flatMap(({ rows }) => rows.map(({ pid }) => pid))).size;
      if (opened !== count) throw new Error(`${String(opened)} of ${String(count)} connections`);
    },
  };
}
