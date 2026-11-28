import { DiBag } from 'di-bag';
import { createResearchAddCommand } from './research-add.command';
import { createResearchAddService } from './research-add.feature';

/** `puni navigator research add`; the records module supplies the record filing, the host the call's env. */
export const navigatorResearchModule = DiBag.createBuilder()
  .withServices({
    navigatorResearchAddService: createResearchAddService,
  })
  .withServices({ navigatorResearchAddCommand: createResearchAddCommand })
  .buildModule({
    exportedServiceKeys: ['navigatorResearchAddCommand', 'navigatorResearchAddService'],
    moduleLabel: 'puni-navigator-research',
  });
