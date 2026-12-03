import { DiBag } from 'di-bag';
import type { PlanRequirements } from './contract';
import type { FiledPlansRequirements } from './filed-plans.resource';
import type { PlanStatusRequirements } from './plan-status';
import { navigatorPlanModule } from './module';

declare const requirements: PlanRequirements & FiledPlansRequirements & PlanStatusRequirements;

DiBag.createBuilder()
  .withInstalledModules([navigatorPlanModule])
  .withServices({
    recordFiling: () => requirements.recordFiling,
    recordsCatalog: () => requirements.recordsCatalog,
    checkoutFiles: () => requirements.checkoutFiles,
    checkoutRegistry: () => requirements.checkoutRegistry,
    remoteRecords: () => requirements.remoteRecords,
    clock: () => requirements.clock,
  })
  .verifyGraphAtCompileTime() satisfies void;
