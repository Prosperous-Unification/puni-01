import { DiBag } from 'di-bag';
import { createCheckoutFiles } from './checkout-files.resource';
import { createProjectScope } from './project-scope.resource';
import { createRepositoryPairs } from './repository-pairs.resource';
import { createRepositoryRegistry } from './repository-registry.resource';

export const checkoutModule = DiBag.createBuilder()
  .withServices({
    checkoutRegistry: createRepositoryRegistry,
    checkoutFiles: createCheckoutFiles,
    checkoutProjectScope: createProjectScope,
  })
  .buildModule({
    exportedServiceKeys: ['checkoutRegistry', 'checkoutFiles', 'checkoutProjectScope'],
    moduleLabel: 'puni-shared-checkout',
  });

/** Apart from {@link checkoutModule}, for the one library that routes a session by its Git checkout. */
export const repositoryPairsModule = DiBag.createBuilder()
  .withServices({ repositoryPairs: createRepositoryPairs })
  .buildModule({
    exportedServiceKeys: ['repositoryPairs'],
    moduleLabel: 'puni-shared-checkout-pairs',
  });
