import { DiBag } from 'di-bag';
import { createResearchServices } from './research-services.feature';

/** The services of `puni navigator research add`; the records module supplies the record filing. */
export const navigatorResearchModule = DiBag.createBuilder()
  .withServices({ navigatorResearchServices: createResearchServices })
  .buildModule({
    exportedServiceKeys: ['navigatorResearchServices'],
    moduleLabel: 'puni-navigator-research',
  });
