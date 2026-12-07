import { DiBag } from 'di-bag';
import { createPlanningSettings } from './planning-settings.resource';

export const planningModule = DiBag.createBuilder()
  .withServices({ planningSettings: createPlanningSettings })
  .buildModule({
    exportedServiceKeys: ['planningSettings'],
    moduleLabel: 'puni-shared-planning',
  });
