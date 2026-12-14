import type { DBAdapter } from 'better-auth';
import { DiBag } from 'di-bag';
import { createEnvironmentSecretStore } from './environment-secret-store.repository';
import { createSecretEnvelopes } from './envelopes.repository';
import { withSecretColumns } from './wrapper.repository';

const shared = 'singleton:one-per-container-tree';

/**
 * Asks its host for `secretSettings` and `clock`. The host wraps better-auth's adapter with
 * `wrapAuthAdapter` and gives better-auth and the store's repositories the same wrapped one.
 */
export const secretsModule = DiBag.createBuilder()
  .withServices({
    secretStore: DiBag.providerWithLifetime({
      provider: createEnvironmentSecretStore,
      lifetime: shared,
    }),
    secretEnvelopes: DiBag.providerWithLifetime({
      provider: createSecretEnvelopes,
      lifetime: shared,
    }),
    wrapAuthAdapter: DiBag.providerWithLifetime({
      provider:
        ({ secretEnvelopes }: { secretEnvelopes: ReturnType<typeof createSecretEnvelopes> }) =>
        (adapter: DBAdapter) =>
          withSecretColumns(adapter, secretEnvelopes),
      lifetime: shared,
    }),
  })
  .buildModule({
    exportedServiceKeys: ['secretStore', 'wrapAuthAdapter'],
    moduleLabel: 'puni-user-platform-secrets',
  });
