import { DiBag } from 'di-bag';
import type { PuniResourcesRequirements } from './contract';
import { dashResourcesModule } from './module';
import type { PuniResourceWorktreesRequirements } from './worktrees.resource';

declare const requirements: PuniResourcesRequirements & PuniResourceWorktreesRequirements;

DiBag.createBuilder()
  .withInstalledModules([dashResourcesModule])
  .withServices({
    checkoutRegistry: () => requirements.checkoutRegistry,
    git: () => requirements.git,
    processRunner: () => requirements.processRunner,
  })
  .verifyGraphAtCompileTime() satisfies void;
