import { DiBag } from 'di-bag';
import { createPlanningSettings } from './planning-settings.resource';

/** The settings of the planning workflows; the host supplies `git`. */
export const planningModule = DiBag.createBuilder()
  .withServices({ planningSettings: createPlanningSettings })
  .buildModule({
    exportedServiceKeys: ['planningSettings'],
    moduleLabel: 'puni-shared-planning',
  });
