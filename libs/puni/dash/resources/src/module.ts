import { DiBag } from 'di-bag';
import { createResources } from './resources.feature';
import { createResourcesServices } from './resources-services.feature';
import { createResourceWorktrees } from './worktrees.resource';

export const dashResourcesModule = DiBag.createBuilder()
  .withServices({ resourceWorktrees: createResourceWorktrees })
  .withServices({ resources: createResources })
  .withServices({ dashResourcesServices: createResourcesServices })
  .buildModule({
    exportedServiceKeys: ['dashResourcesServices'],
    moduleLabel: 'puni-dash-resources',
  });
