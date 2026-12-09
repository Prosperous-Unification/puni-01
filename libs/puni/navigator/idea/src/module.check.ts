import { DiBag } from 'di-bag';
import type { PuniIdeaRequirements } from './contract';
import { navigatorIdeaModule } from './module';

declare const requirements: PuniIdeaRequirements;

DiBag.createBuilder()
  .withInstalledModules([navigatorIdeaModule])
  .withServices({
    recordFiling: () => requirements.recordFiling,
  })
  .verifyGraphAtCompileTime() satisfies void;
