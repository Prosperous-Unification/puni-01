import { DiBag } from 'di-bag';
import type { PuniRunRequirements } from './contract';
import { dashRunModule } from './module';

declare const requirements: PuniRunRequirements;

DiBag.createBuilder()
  .withInstalledModules([dashRunModule])
  .withServices({
    recordFiling: () => requirements.recordFiling,
  })
  .verifyGraphAtCompileTime() satisfies void;
