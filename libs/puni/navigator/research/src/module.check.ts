import { DiBag } from 'di-bag';
import type { ResearchRequirements } from './contract';
import { navigatorResearchModule } from './module';

declare const requirements: ResearchRequirements;

DiBag.createBuilder()
  .withInstalledModules([navigatorResearchModule])
  .withServices({
    recordFiling: () => requirements.recordFiling,
    serviceEnv: DiBag.providerWithLifetime({
      provider: () => requirements.serviceEnv,
      lifetime: 'scoped:one-per-container',
    }),
  })
  .verifyGraphAtCompileTime() satisfies void;
