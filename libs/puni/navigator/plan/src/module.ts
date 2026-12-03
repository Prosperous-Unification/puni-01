import { DiBag } from 'di-bag';
import { createFiledPlans } from './filed-plans.resource';
import { createPlanServices } from './plan-services.feature';

/** The services of `puni navigator plan add`, `plan advance` and `plan export`, over the records and checkout modules and the clock. */
export const navigatorPlanModule = DiBag.createBuilder()
  .withServices({ filedPlans: createFiledPlans })
  .withServices({ navigatorPlanServices: createPlanServices })
  .buildModule({
    exportedServiceKeys: ['navigatorPlanServices'],
    moduleLabel: 'puni-navigator-plan',
  });
