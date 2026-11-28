import { DiBag } from 'di-bag';
import { createCallSecrets } from './call-secrets.resource';

/**
 * `serviceSecrets`, one per call container, released when that container closes. It needs the
 * call's `serviceEnv`, so it is scoped as the env is, and the host's `secretProviders`.
 */
export const serviceModule = DiBag.createBuilder()
  .withServices({
    serviceSecrets: DiBag.providerWithLifetime({
      provider: DiBag.providerWithDisposal({
        provider: createCallSecrets,
        disposeService: (secrets) => secrets.release(),
      }),
      lifetime: 'scoped:one-per-container',
    }),
  })
  .buildModule({ exportedServiceKeys: ['serviceSecrets'], moduleLabel: 'puni-shared-service' });
