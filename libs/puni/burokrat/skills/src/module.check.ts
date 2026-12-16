import type { PuniRepositoryPairsRequirements } from '@puni-monorepo/shared-checkout';
import { DiBag } from 'di-bag';
import { burokratSkillsModule } from './module';
import type { PuniRouteHooksRequirements } from './route-hooks.resource';
import type { PuniSkillFilesRequirements } from './skill-files.resource';

declare const requirements: PuniRepositoryPairsRequirements &
  PuniSkillFilesRequirements &
  PuniRouteHooksRequirements;

DiBag.createBuilder()
  .withInstalledModules([burokratSkillsModule])
  .withServices({
    checkoutRegistry: () => requirements.checkoutRegistry,
    git: () => requirements.git,
    fileSystem: () => requirements.fileSystem,
    ambientEnvironment: () => requirements.ambientEnvironment,
    tomlParser: () => requirements.tomlParser,
  })
  .verifyGraphAtCompileTime() satisfies void;
