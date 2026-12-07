import { DiBag } from 'di-bag';
import { createCallSecrets } from './call-secrets.resource';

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
