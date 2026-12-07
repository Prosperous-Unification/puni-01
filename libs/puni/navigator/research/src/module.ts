import { DiBag } from 'di-bag';
import { createResearchServices } from './research-services.feature';

export const navigatorResearchModule = DiBag.createBuilder()
  .withServices({ navigatorResearchServices: createResearchServices })
  .buildModule({
    exportedServiceKeys: ['navigatorResearchServices'],
    moduleLabel: 'puni-navigator-research',
  });
