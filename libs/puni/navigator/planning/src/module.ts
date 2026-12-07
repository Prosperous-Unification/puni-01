import { DiBag } from 'di-bag';
import { createCheckoutState } from './checkout-state.resource';
import { createPlanningServices } from './planning-services.feature';

export const navigatorPlanningModule = DiBag.createBuilder()
  .withServices({ checkoutState: createCheckoutState })
  .withServices({ navigatorPlanningServices: createPlanningServices })
  .buildModule({
    exportedServiceKeys: ['navigatorPlanningServices'],
    moduleLabel: 'puni-navigator-planning',
  });
