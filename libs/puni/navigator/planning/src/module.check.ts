import { DiBag } from 'di-bag';
import type { PuniCheckoutStateRequirements } from './checkout-state.resource';
import type { PuniPlanningRunRequirements } from './contract';
import { navigatorPlanningModule } from './module';

declare const requirements: PuniPlanningRunRequirements & PuniCheckoutStateRequirements;

DiBag.createBuilder()
  .withInstalledModules([navigatorPlanningModule])
  .withServices({
    checkoutRegistry: () => requirements.checkoutRegistry,
    planningSettings: () => requirements.planningSettings,
    git: () => requirements.git,
    workingTreeDigest: () => requirements.workingTreeDigest,
  })
  .verifyGraphAtCompileTime() satisfies void;
