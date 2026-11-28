import { DiBag } from 'di-bag';
import type { WorkflowRunRequirements } from './contract';
import { workflowRunModule } from './module';
import type { ReplyFilesRequirements } from './reply-files.resource';

declare const requirements: WorkflowRunRequirements & ReplyFilesRequirements;

DiBag.createBuilder()
  .withInstalledModules([workflowRunModule])
  .withServices({
    fileSystem: () => requirements.fileSystem,
    workflowEngine: () => requirements.workflowEngine,
    workflowCatalog: DiBag.providerWithLifetime({
      provider: () => requirements.workflowCatalog,
      lifetime: 'scoped:one-per-container',
    }),
    serviceEnv: DiBag.providerWithLifetime({
      provider: () => requirements.serviceEnv,
      lifetime: 'scoped:one-per-container',
    }),
  })
  .verifyGraphAtCompileTime() satisfies void;
