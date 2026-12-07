import { DiBag } from 'di-bag';
import type { PuniWikiRequirements } from './contract';
import { burokratWikiModule } from './module';

declare const requirements: PuniWikiRequirements;

DiBag.createBuilder()
  .withInstalledModules([burokratWikiModule])
  .withServices({
    checkoutRegistry: () => requirements.checkoutRegistry,
    checkoutFiles: () => requirements.checkoutFiles,
    projectSources: () => requirements.projectSources,
  })
  .verifyGraphAtCompileTime() satisfies void;
