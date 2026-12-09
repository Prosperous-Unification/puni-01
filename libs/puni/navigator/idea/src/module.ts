import { DiBag } from 'di-bag';
import { createIdeaServices } from './idea-services.feature';

export const navigatorIdeaModule = DiBag.createBuilder()
  .withServices({ navigatorIdeaServices: createIdeaServices })
  .buildModule({
    exportedServiceKeys: ['navigatorIdeaServices'],
    moduleLabel: 'puni-navigator-idea',
  });
