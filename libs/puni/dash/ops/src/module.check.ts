import { DiBag } from 'di-bag';
import type { OpsRequirements } from './contract';
import type { ConvergeControllerRequirements } from './converge-controller.resource';
import { dashOpsModule } from './module';
import type { RemoteShellRequirements } from './remote-shell.resource';
import type { TestVmsRequirements } from './test-vms.resource';

declare const requirements: OpsRequirements &
  RemoteShellRequirements &
  TestVmsRequirements &
  ConvergeControllerRequirements;

DiBag.createBuilder()
  .withInstalledModules([dashOpsModule])
  .withServices({
    checkoutRegistry: () => requirements.checkoutRegistry,
    checkoutFiles: () => requirements.checkoutFiles,
    workflowCatalog: () => requirements.workflowCatalog,
    processRunner: () => requirements.processRunner,
    fileSystem: () => requirements.fileSystem,
    ambientEnvironment: () => requirements.ambientEnvironment,
    hostConfiguration: () => requirements.hostConfiguration,
    clock: () => requirements.clock,
    traceSender: () => requirements.traceSender,
  })
  .verifyGraphAtCompileTime() satisfies void;
