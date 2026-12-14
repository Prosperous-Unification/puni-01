import { randomBytes } from 'node:crypto';
import { onTestFinished } from 'bun:test';
import { oauthDeviceAuthorization, oauthProvider } from '@better-auth/oauth-provider';
import { sso } from '@better-auth/sso';
import type { BetterAuthOptions, BetterAuthPlugin, DBAdapter } from 'better-auth';
import { jwt } from 'better-auth/plugins';
import { DiBag } from 'di-bag';
import { sql } from 'drizzle-orm';
import { openTestStore } from '@puni-monorepo/user-platform-testing';
import { hashedClientSecrets, hashedVerifications, secretsModule } from './index';

/** The columns of the store's own table that the adapter must know to write it. */
const deviceExtension = {
  id: 'device-extension',
  schema: {
    device_extension: {
      fields: {
        deviceCode: { type: 'string', unique: true },
        scopes: { type: 'string[]' },
        targets: { type: 'string[]' },
        lifetimeSeconds: { type: 'number' },
      },
    },
  },
} satisfies BetterAuthPlugin;

export const testAuthOptions = {
  verification: hashedVerifications,
  plugins: [
    sso(),
    jwt(),
    oauthProvider({ loginPage: '/sign-in', consentPage: '/consent', ...hashedClientSecrets }),
    oauthDeviceAuthorization(),
    deviceExtension,
  ],
} satisfies BetterAuthOptions;

/**
 * An empty store of `dialect` for the running test, with better-auth's adapter over it wrapped as
 * the module of this library does it.
 */
export async function openSecretStore(dialect: 'sqlite' | 'postgres') {
  const store = await openTestStore(dialect);
  const container = DiBag.createBuilder()
    .withInstalledModules([secretsModule])
    .withServices({
      secretSettings: DiBag.providerWithLifetime({
        provider: () => ({
          columnKeyPath: 'auth/column-key',
          leaseSeconds: 60,
          environment: {
            PUNI_SECRET_AUTH__COLUMN_KEY__V1: randomBytes(32).toString('base64'),
          },
        }),
        lifetime: 'singleton:one-per-container-tree',
      }),
      clock: DiBag.providerWithLifetime({
        provider: () => ({ now: () => new Date() }),
        lifetime: 'singleton:one-per-container-tree',
      }),
    })
    .buildContainer();
  onTestFinished(async () => {
    await container.close();
    await store.close();
  });
  const { transactions } = store;
  const unwrapped = store.betterAuthDatabase(testAuthOptions);
  const adapter: DBAdapter = container.resolve('wrapAuthAdapter')(unwrapped);
  return {
    adapter,
    /** The column in every row as the database has it, read past every adapter. */
    readRaw: async (table: string, column: string): Promise<unknown[]> => {
      const name = sql.identifier(column);
      if (transactions.dialect === 'sqlite') {
        const from = sql.identifier(table);
        return (await transactions.database.values(sql`select ${name} from ${from}`)).flat();
      }
      const from = sql`puni_auth.${sql.identifier(table)}`;
      const { rows } = await transactions.database.execute(sql`select ${name} from ${from}`);
      return rows.map((row) => row[column]);
    },
  };
}
