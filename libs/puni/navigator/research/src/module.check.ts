import { DiBag } from 'di-bag';
import type { PuniResearchRequirements } from './contract';
import { navigatorResearchModule } from './module';

declare const requirements: PuniResearchRequirements;

DiBag.createBuilder()
  .withInstalledModules([navigatorResearchModule])
  .withServices({
    recordFiling: () => requirements.recordFiling,
  })
  .verifyGraphAtCompileTime() satisfies void;
