import { DiBag } from 'di-bag';
import type { ResourcesCallRequirements, ResourcesRequirements } from './contract';
import { dashResourcesModule } from './module';
import type { ResourceWorktreesRequirements } from './worktrees.resource';

declare const requirements: ResourcesRequirements &
  ResourcesCallRequirements &
  ResourceWorktreesRequirements;

DiBag.createBuilder()
  .withInstalledModules([dashResourcesModule])
  .withServices({
    checkoutRegistry: () => requirements.checkoutRegistry,
    git: () => requirements.git,
    processRunner: () => requirements.processRunner,
    serviceEnv: DiBag.providerWithLifetime({
      provider: () => requirements.serviceEnv,
      lifetime: 'scoped:one-per-container',
    }),
  })
  .verifyGraphAtCompileTime() satisfies void;
