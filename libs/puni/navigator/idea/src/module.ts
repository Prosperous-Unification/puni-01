import { DiBag } from 'di-bag';
import { createIdeaServices } from './idea-services.feature';
import { createIdeaToday } from './idea-today.resource';

export const navigatorIdeaModule = DiBag.createBuilder()
  .withServices({ ideaToday: createIdeaToday, navigatorIdeaServices: createIdeaServices })
  .buildModule({
    exportedServiceKeys: ['navigatorIdeaServices'],
    moduleLabel: 'puni-navigator-idea',
  });
