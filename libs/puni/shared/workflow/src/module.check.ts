import { DiBag } from 'di-bag';
import type { PuniWorkflowRequirements } from './contract';
import { workflowModule } from './module';

declare const requirements: PuniWorkflowRequirements;

DiBag.createBuilder()
  .withInstalledModules([workflowModule])
  .withServices({
    fileSystem: () => requirements.fileSystem,
    clock: () => requirements.clock,
    timers: () => requirements.timers,
    ids: () => requirements.ids,
    hostConfiguration: () => requirements.hostConfiguration,
    ambientEnvironment: () => requirements.ambientEnvironment,
    secretProviders: () => requirements.secretProviders,
    agentAdapters: () => requirements.agentAdapters,
    runSandboxes: () => requirements.runSandboxes,
    checkoutRegistry: () => requirements.checkoutRegistry,
    roundSlots: () => requirements.roundSlots,
    performanceLog: () => requirements.performanceLog,
    processStopper: () => requirements.processStopper,
    runStores: () => requirements.runStores,
    traceSender: () => requirements.traceSender,
  })
  .verifyGraphAtCompileTime() satisfies void;
