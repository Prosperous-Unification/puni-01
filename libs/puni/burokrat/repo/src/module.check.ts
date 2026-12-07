import { DiBag } from 'di-bag';
import type { PuniRepoRequirements } from './contract';
import { burokratRepoModule } from './module';

declare const requirements: PuniRepoRequirements;

DiBag.createBuilder()
  .withInstalledModules([burokratRepoModule])
  .withServices({
    checkoutRegistry: () => requirements.checkoutRegistry,
    checkoutFiles: () => requirements.checkoutFiles,
    programSource: () => requirements.programSource,
    latestRules: () => requirements.latestRules,
  })
  .verifyGraphAtCompileTime() satisfies void;
