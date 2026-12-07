import type { PuniRepositoryRegistryResource } from '@puni-monorepo/shared-checkout';
import { DiBag } from 'di-bag';
import type { PuniWorkflowGroupRequirements } from './contract';
import { workflowRunModule } from './module';
import type { PuniJsonFilesRequirements } from './json-files.resource';
import type { PuniRepositoryWorkflowFilesRequirements } from './repository-workflows.resource';

declare const requirements: PuniWorkflowGroupRequirements &
  PuniJsonFilesRequirements &
  PuniRepositoryWorkflowFilesRequirements & {
    readonly checkoutRegistry: PuniRepositoryRegistryResource;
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
