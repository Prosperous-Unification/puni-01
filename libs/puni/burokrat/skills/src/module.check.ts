import { DiBag } from 'di-bag';
import type { PuniSkillsRequirements } from './contract';
import { burokratSkillsModule } from './module';
import type { PuniSkillFilesRequirements } from './skill-files.resource';

declare const requirements: PuniSkillsRequirements & PuniSkillFilesRequirements;

DiBag.createBuilder()
  .withInstalledModules([burokratSkillsModule])
  .withServices({
    checkoutRegistry: () => requirements.checkoutRegistry,
    fileSystem: () => requirements.fileSystem,
  })
  .verifyGraphAtCompileTime() satisfies void;
