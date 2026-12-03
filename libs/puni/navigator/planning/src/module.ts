import { DiBag } from 'di-bag';
import { createCheckoutState } from './checkout-state.resource';
import { createPlanningServices } from './planning-services.feature';

/**
 * The services that pin a planning run and compare where it stands with that; the host supplies git
 * and the working tree's digest, the checkout module `checkoutRegistry` and `checkoutFiles`, and the
 * planning module `planningSettings`.
 */
export const navigatorPlanningModule = DiBag.createBuilder()
  .withServices({ checkoutState: createCheckoutState })
  .withServices({ navigatorPlanningServices: createPlanningServices })
  .buildModule({
    exportedServiceKeys: ['navigatorPlanningServices'],
    moduleLabel: 'puni-navigator-planning',
  });
