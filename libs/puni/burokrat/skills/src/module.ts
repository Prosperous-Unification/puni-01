import { DiBag } from 'di-bag';
import { createSkillsInstaller, createSkillsServices } from './install-skills.feature';
import { createRouteHooks, createSkillsRouter } from './route-hooks.resource';
import { createSkillFiles } from './skill-files.resource';

export const burokratSkillsModule = DiBag.createBuilder()
  .withServices({ skillFiles: createSkillFiles, routeHooks: createRouteHooks })
  .withServices({ skillsInstaller: createSkillsInstaller, skillsRouter: createSkillsRouter })
  .withServices({ burokratSkillsServices: createSkillsServices })
  .buildModule({
    exportedServiceKeys: ['burokratSkillsServices'],
    moduleLabel: 'puni-burokrat-skills',
  });
