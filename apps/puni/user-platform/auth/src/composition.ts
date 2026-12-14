import { betterAuth, type DBAdapter } from 'better-auth';
import { DiBag } from 'di-bag';
import { secretsModule } from '@puni-monorepo/user-platform-secrets';
import { storeModule, storeRepositoryModule } from '@puni-monorepo/user-platform-store';
import { authPath, betterAuthOptionsOf } from './better-auth';
import { readAuthSettings } from './settings';
import { createHttpApp } from './transport/http-app';

const shared = 'singleton:one-per-container-tree';
const columnKeyPath = 'auth/column-key';
const secretLeaseSeconds = 300;

/**
 * Auth as `variables`, the environment, configures it, and rejects naming a missing setting or
 * secret. better-auth and the repositories share one adapter, the one that encrypts and hashes the
 * columns that hold secrets.
 */
export async function composeAuth(variables: Readonly<Record<string, string | undefined>>) {
  const settings = readAuthSettings(variables);
  const container = DiBag.createBuilder()
    .withInstalledModules([storeModule, storeRepositoryModule, secretsModule])
    .withServices({
      storeConfig: DiBag.providerWithLifetime({
        provider: () => settings.storeConfig,
        lifetime: shared,
      }),
      secretSettings: DiBag.providerWithLifetime({
        provider: () => ({
          columnKeyPath,
          leaseSeconds: secretLeaseSeconds,
          environment: variables,
        }),
        lifetime: shared,
      }),
      clock: DiBag.providerWithLifetime({
        provider: () => ({ now: () => new Date() }),
        lifetime: shared,
      }),
      authOptions: DiBag.providerWithLifetime({
        provider: () => betterAuthOptionsOf(settings),
        lifetime: shared,
      }),
      authAdapter: DiBag.providerWithLifetime({
        provider: ({
          betterAuthDatabase,
          wrapAuthAdapter,
          authOptions,
        }: {
          betterAuthDatabase: (options: ReturnType<typeof betterAuthOptionsOf>) => DBAdapter;
          wrapAuthAdapter: (adapter: DBAdapter) => DBAdapter;
          authOptions: ReturnType<typeof betterAuthOptionsOf>;
        }) => wrapAuthAdapter(betterAuthDatabase(authOptions)),
        lifetime: shared,
      }),
    })
    .buildContainer();
  try {
    // Read here, since a missing key would else show only at the first sign-in.
    await container.resolve('secretStore').get({ path: columnKeyPath });
    const authAdapter = container.resolve('authAdapter');
    const auth = betterAuth({ ...container.resolve('authOptions'), database: () => authAdapter });
    await auth.$context;
    const people = container.resolve('people');
    return {
      auth,
      transactionRunner: container.resolve('transactionRunner'),
      http: createHttpApp({
        authPath,
        answerAuthRequest: auth.handler,
        readStore: () => people.byId('nobody'),
      }),
      port: settings.port,
      close: () => container.close(),
    };
  } catch (cause) {
    await container.close();
    throw cause;
  }
}
