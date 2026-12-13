import { DiBag } from 'di-bag';
import type { PuniSkillsRequirements } from './contract';
import { burokratSkillsModule } from './module';
import type { PuniRouteHooksRequirements } from './route-hooks.resource';
import type { PuniSkillFilesRequirements } from './skill-files.resource';

declare const requirements: PuniSkillsRequirements &
  PuniSkillFilesRequirements &
  PuniRouteHooksRequirements;

DiBag.createBuilder()
  .withInstalledModules([burokratSkillsModule])
  .withServices({
    checkoutRegistry: () => requirements.checkoutRegistry,
    fileSystem: () => requirements.fileSystem,
    ambientEnvironment: () => requirements.ambientEnvironment,
    tomlParser: () => requirements.tomlParser,
  })
  .verifyGraphAtCompileTime() satisfies void;
