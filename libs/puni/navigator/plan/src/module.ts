import { DiBag } from 'di-bag';
import { createPlanServices } from './plan-services.feature';

/** The services of `puni navigator plan add` and `plan advance`; the records module supplies the record filing. */
export const navigatorPlanModule = DiBag.createBuilder()
  .withServices({ navigatorPlanServices: createPlanServices })
  .buildModule({
    exportedServiceKeys: ['navigatorPlanServices'],
    moduleLabel: 'puni-navigator-plan',
  });
