import type { RepositoryRegistryResource } from '@puni-monorepo/shared-checkout';
import { DiBag } from 'di-bag';
import type { WorkflowRunRequirements } from './contract';
import { workflowRunModule } from './module';
import type { ReplyFilesRequirements } from './reply-files.resource';
import type { RepositoryWorkflowFilesRequirements } from './repository-workflows.resource';

declare const requirements: WorkflowRunRequirements &
  ReplyFilesRequirements &
  RepositoryWorkflowFilesRequirements & {
    readonly checkoutRegistry: RepositoryRegistryResource;
  };

DiBag.createBuilder()
  .withInstalledModules([workflowRunModule])
  .withServices({
    fileSystem: () => requirements.fileSystem,
    workflowModules: () => requirements.workflowModules,
    checkoutRegistry: () => requirements.checkoutRegistry,
    workflowEngine: () => requirements.workflowEngine,
    workflowCatalog: DiBag.providerWithLifetime({
      provider: () => requirements.workflowCatalog,
      lifetime: 'scoped:one-per-container',
    }),
  })
  .verifyGraphAtCompileTime() satisfies void;
