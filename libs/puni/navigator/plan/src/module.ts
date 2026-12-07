import { DiBag } from 'di-bag';
import { createFiledPlans } from './filed-plans.resource';
import { createPlanRunServices, createPlanServices } from './plan-services.feature';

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
