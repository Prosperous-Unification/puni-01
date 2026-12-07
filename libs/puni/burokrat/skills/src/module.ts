import { DiBag } from 'di-bag';
import { createSkillsInstaller, createSkillsServices } from './install-skills.feature';
import { createSkillFiles } from './skill-files.resource';

export const burokratSkillsModule = DiBag.createBuilder()
  .withServices({ skillFiles: createSkillFiles })
  .withServices({ skillsInstaller: createSkillsInstaller })
  .withServices({ burokratSkillsServices: createSkillsServices })
  .buildModule({
    exportedServiceKeys: ['burokratSkillsServices'],
    moduleLabel: 'puni-burokrat-skills',
  });
