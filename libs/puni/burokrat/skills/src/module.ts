import { DiBag } from 'di-bag';
import { createSkillsInstaller, createSkillsServices } from './install-skills.feature';
import { createSkillFiles } from './skill-files.resource';

/** The service of `puni burokrat skills install` over the host's checkout registry and file system. */
export const burokratSkillsModule = DiBag.createBuilder()
  .withServices({ skillFiles: createSkillFiles })
  .withServices({ skillsInstaller: createSkillsInstaller })
  .withServices({ burokratSkillsServices: createSkillsServices })
  .buildModule({
    exportedServiceKeys: ['burokratSkillsServices'],
    moduleLabel: 'puni-burokrat-skills',
  });
