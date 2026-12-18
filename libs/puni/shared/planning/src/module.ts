import { settingsAtRef } from './settings-at-ref.resource';
import { DiBag } from 'di-bag';
import { createPlanningSettings } from './planning-settings.resource';

export const planningModule = DiBag.createBuilder()
  .withServices({ planningSettings: createPlanningSettings })
  .buildModule({
    exportedServiceKeys: ['planningSettings'],
    moduleLabel: 'puni-shared-planning',
  });

/** The settings reader can run without installing route hooks in either checkout. */
export const settingsExplanationModule = DiBag.createBuilder()
  .withServices({ settingsAtRef })
  .buildModule({
    exportedServiceKeys: ['settingsAtRef'],
    moduleLabel: 'puni-settings-explanation',
  });
