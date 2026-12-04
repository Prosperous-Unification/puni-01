import { DiBag } from 'di-bag';
import { createFiledPlans } from './filed-plans.resource';
import { createPlanRunServices, createPlanServices } from './plan-services.feature';

/** The services of `puni navigator plan add` and `plan export`, and what judges a drafted plan of form 2, over the records and checkout modules, the records of a remote and the clock. */
export const navigatorPlanModule = DiBag.createBuilder()
  .withServices({ filedPlans: createFiledPlans })
  .withServices({
    navigatorPlanServices: createPlanServices,
    navigatorPlanRunServices: createPlanRunServices,
  })
  .buildModule({
    exportedServiceKeys: ['navigatorPlanServices', 'navigatorPlanRunServices'],
    moduleLabel: 'puni-navigator-plan',
  });
