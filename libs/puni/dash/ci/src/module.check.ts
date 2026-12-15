import { DiBag } from 'di-bag';
import { dashCiModule } from './module';
import type { PuniTreeVersionsRequirements } from './tree-versions.resource';

declare const requirements: PuniTreeVersionsRequirements;

DiBag.createBuilder()
  .withInstalledModules([dashCiModule])
  .withServices({
    git: () => requirements.git,
    processRunner: () => requirements.processRunner,
  })
  .verifyGraphAtCompileTime() satisfies void;
