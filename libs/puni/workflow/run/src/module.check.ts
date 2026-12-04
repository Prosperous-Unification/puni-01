import type { RepositoryRegistryResource } from '@puni-monorepo/shared-checkout';
import { DiBag } from 'di-bag';
import type { WorkflowRunRequirements } from './contract';
import { workflowRunModule } from './module';
import type { JsonFilesRequirements } from './json-files.resource';
import type { RepositoryWorkflowFilesRequirements } from './repository-workflows.resource';

declare const requirements: WorkflowRunRequirements &
  JsonFilesRequirements &
  RepositoryWorkflowFilesRequirements & {
    readonly checkoutRegistry: RepositoryRegistryResource;
  };

DiBag.createBuilder()
  .withInstalledModules([workflowRunModule])
  .withServices({
    fileSystem: () => requirements.fileSystem,
    workflowModules: () => requirements.workflowModules,
    workflowDeclarations: () => requirements.workflowDeclarations,
    checkoutRegistry: () => requirements.checkoutRegistry,
    workflowRunLocator: () => requirements.workflowRunLocator,
    wbsPlans: () => requirements.wbsPlans,
    serviceSecrets: () => requirements.serviceSecrets,
    workflowCatalog: DiBag.providerWithLifetime({
      provider: () => requirements.workflowCatalog,
      lifetime: 'scoped:one-per-container',
    }),
  })
  .verifyGraphAtCompileTime() satisfies void;
