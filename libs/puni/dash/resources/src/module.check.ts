import { DiBag } from 'di-bag';
import type { PuniResourcesRequirements } from './contract';
import { dashResourcesModule } from './module';
import type { PuniWorktreesResourceRequirements } from './worktrees.resource';

declare const requirements: PuniResourcesRequirements & PuniWorktreesResourceRequirements;

DiBag.createBuilder()
  .withInstalledModules([dashResourcesModule])
  .withServices({
    checkoutRegistry: () => requirements.checkoutRegistry,
    git: () => requirements.git,
    processRunner: () => requirements.processRunner,
  })
  .verifyGraphAtCompileTime() satisfies void;
