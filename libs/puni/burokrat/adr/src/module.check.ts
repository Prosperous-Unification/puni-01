import { DiBag } from 'di-bag';
import type { PuniAdrRequirements } from './contract';
import { burokratAdrModule } from './module';

declare const requirements: PuniAdrRequirements;

DiBag.createBuilder()
  .withInstalledModules([burokratAdrModule])
  .withServices({
    recordFiling: () => requirements.recordFiling,
  })
  .verifyGraphAtCompileTime() satisfies void;
