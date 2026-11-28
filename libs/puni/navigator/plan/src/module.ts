import { DiBag } from 'di-bag';
import { createPlanAddCommand } from './plan-add.command';
import { createPlanAddService } from './plan-add.feature';

/** `puni navigator plan add`; the records module supplies the record filing, the host the call's env. */
export const navigatorPlanModule = DiBag.createBuilder()
  .withServices({ navigatorPlanAddService: createPlanAddService })
  .withServices({ navigatorPlanAddCommand: createPlanAddCommand })
  .buildModule({
    exportedServiceKeys: ['navigatorPlanAddCommand', 'navigatorPlanAddService'],
    moduleLabel: 'puni-navigator-plan',
  });
