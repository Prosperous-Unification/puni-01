import { DiBag } from 'di-bag';
import type { WorkflowRequirements } from './contract';
import { workflowModule } from './module';

declare const requirements: WorkflowRequirements;

DiBag.createBuilder()
  .withInstalledModules([workflowModule])
  .withServices({ fileSystem: () => requirements.fileSystem })
  .verifyGraphAtCompileTime() satisfies void;
