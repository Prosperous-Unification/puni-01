import { DiBag } from 'di-bag';
import type { WorkflowRequirements } from './contract';
import { workflowModule } from './module';

declare const requirements: WorkflowRequirements;

DiBag.createBuilder()
  .withInstalledModules([workflowModule])
  .withServices({
    fileSystem: () => requirements.fileSystem,
    clock: () => requirements.clock,
    timers: () => requirements.timers,
    hostConfiguration: () => requirements.hostConfiguration,
    ambientEnvironment: () => requirements.ambientEnvironment,
    secretProviders: () => requirements.secretProviders,
    agentAdapters: () => requirements.agentAdapters,
    runStores: () => requirements.runStores,
  })
  .verifyGraphAtCompileTime() satisfies void;
