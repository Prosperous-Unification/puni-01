import { DiBag } from 'di-bag';
import type { PlanRequirements } from './contract';
import type { FiledPlansRequirements } from './filed-plans.resource';
import { navigatorPlanModule } from './module';

declare const requirements: PlanRequirements & FiledPlansRequirements;

DiBag.createBuilder()
  .withInstalledModules([navigatorPlanModule])
  .withServices({
    recordFiling: () => requirements.recordFiling,
    recordsCatalog: () => requirements.recordsCatalog,
    checkoutRegistry: () => requirements.checkoutRegistry,
    checkoutFiles: () => requirements.checkoutFiles,
    clock: () => requirements.clock,
  })
  .verifyGraphAtCompileTime() satisfies void;
