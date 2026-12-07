import { DiBag } from 'di-bag';
import type { PuniDashRunRequirements } from './contract';
import { dashRunModule } from './module';

declare const requirements: PuniDashRunRequirements;

DiBag.createBuilder()
  .withInstalledModules([dashRunModule])
  .withServices({
    recordFiling: () => requirements.recordFiling,
  })
  .verifyGraphAtCompileTime() satisfies void;
