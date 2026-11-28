import { DiBag } from 'di-bag';
import type { AdrRequirements } from './contract';
import { burokratAdrModule } from './module';

declare const requirements: AdrRequirements;

DiBag.createBuilder()
  .withInstalledModules([burokratAdrModule])
  .withServices({
    recordFiling: () => requirements.recordFiling,
    serviceEnv: DiBag.providerWithLifetime({
      provider: () => requirements.serviceEnv,
      lifetime: 'scoped:one-per-container',
    }),
  })
  .verifyGraphAtCompileTime() satisfies void;
