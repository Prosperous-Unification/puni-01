import { DiBag } from 'di-bag';
import type { PuniLockPort } from '@puni-monorepo/user-platform-ports';
import type { PuniStoreConfig } from './contract';
import { storeModule } from './module';

declare const storeConfig: PuniStoreConfig;

DiBag.createBuilder()
  .withInstalledModules([storeModule])
  .withServices({
    storeConfig: DiBag.providerWithLifetime({
      provider: () => storeConfig,
      lifetime: 'singleton:one-per-container-tree',
    }),
    lockPort: ({ storeLocks }: { storeLocks: PuniLockPort }) => storeLocks,
  })
  .verifyGraphAtCompileTime() satisfies void;
