import { DiBag } from 'di-bag';
import type { GraphEngineRequirements, WorkflowRequirements } from './contract';
import { workflowModule } from './module';

declare const requirements: WorkflowRequirements & GraphEngineRequirements;

DiBag.createBuilder()
  .withInstalledModules([workflowModule])
  .withServices({
    fileSystem: () => requirements.fileSystem,
    clock: () => requirements.clock,
    runStores: () => requirements.runStores,
  })
  .verifyGraphAtCompileTime() satisfies void;
