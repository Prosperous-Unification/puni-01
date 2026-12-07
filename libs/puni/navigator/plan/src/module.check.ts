import { DiBag } from 'di-bag';
import type { PuniPlanRequirements } from './contract';
import type { PuniFiledPlansRequirements } from './filed-plans.resource';
import { navigatorPlanModule } from './module';

declare const requirements: PuniPlanRequirements & PuniFiledPlansRequirements;

DiBag.createBuilder()
  .withInstalledModules([navigatorPlanModule])
  .withServices({
    recordFiling: () => requirements.recordFiling,
    recordsCatalog: () => requirements.recordsCatalog,
    checkoutRegistry: () => requirements.checkoutRegistry,
    remoteRecords: () => requirements.remoteRecords,
    clock: () => requirements.clock,
  })
  .verifyGraphAtCompileTime() satisfies void;
