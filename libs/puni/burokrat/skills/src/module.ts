import { repositoryPairsModule } from '@puni-monorepo/shared-checkout';
import { DiBag } from 'di-bag';
import { createSkillsInstaller, createSkillsServices } from './install-skills.feature';
import { createRouteHooks, createRouteDirectives } from './route-hooks.resource';
import { createSkillFiles } from './skill-files.resource';

export const burokratSkillsModule = DiBag.createBuilder()
  .withInstalledModules([repositoryPairsModule])
  .withServices({ skillFiles: createSkillFiles, routeHooks: createRouteHooks })
  .withServices({ skillsInstaller: createSkillsInstaller, routeDirectives: createRouteDirectives })
  .withServices({ burokratSkillsServices: createSkillsServices })
  .buildModule({
    exportedServiceKeys: ['burokratSkillsServices'],
    moduleLabel: 'puni-burokrat-skills',
  });
