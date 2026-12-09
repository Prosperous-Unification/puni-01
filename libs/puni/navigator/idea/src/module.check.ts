import { DiBag } from 'di-bag';
import type { PuniIdeaRequirements } from './contract';
import type { PuniIdeaTodayRequirements } from './idea-today.resource';
import { navigatorIdeaModule } from './module';

declare const requirements: Omit<PuniIdeaRequirements, 'ideaToday'> & PuniIdeaTodayRequirements;

DiBag.createBuilder()
  .withInstalledModules([navigatorIdeaModule])
  .withServices({
    recordFiling: () => requirements.recordFiling,
    checkoutRegistry: () => requirements.checkoutRegistry,
    checkoutFiles: () => requirements.checkoutFiles,
    recordsCatalog: () => requirements.recordsCatalog,
    clock: () => requirements.clock,
  })
  .verifyGraphAtCompileTime() satisfies void;
