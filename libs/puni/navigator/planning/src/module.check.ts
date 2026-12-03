import { DiBag } from 'di-bag';
import type { CheckoutStateRequirements } from './checkout-state.resource';
import type { PlanningRunRequirements } from './contract';
import { navigatorPlanningModule } from './module';

declare const requirements: PlanningRunRequirements & CheckoutStateRequirements;

DiBag.createBuilder()
  .withInstalledModules([navigatorPlanningModule])
  .withServices({
    checkoutRegistry: () => requirements.checkoutRegistry,
    checkoutFiles: () => requirements.checkoutFiles,
    planningSettings: () => requirements.planningSettings,
    git: () => requirements.git,
    processRunner: () => requirements.processRunner,
    workingTreeDigest: () => requirements.workingTreeDigest,
  })
  .verifyGraphAtCompileTime() satisfies void;
