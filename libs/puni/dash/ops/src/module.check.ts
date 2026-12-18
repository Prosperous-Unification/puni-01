import { DiBag } from 'di-bag';
import type { PuniOpsRequirements } from './contract';
import type { PuniConvergeControllerRequirements } from './converge-controller.resource';
import type { PuniHostMemoryRequirements } from './host-memory.resource';
import type { PuniInfraTestRecordsRequirements } from './infra-test-records.resource';
import type { PuniK9sSessionRequirements } from './k9s/k9s-session.resource';
import { dashOpsModule } from './module';
import type { PuniRemoteShellRequirements } from './remote-shell.resource';
import type { PuniTestServicesRequirements } from './test-services.resource';
import type { PuniTestVmsRequirements } from './test-vms.resource';

declare const requirements: PuniOpsRequirements &
  PuniRemoteShellRequirements &
  PuniTestVmsRequirements &
  PuniTestServicesRequirements &
  PuniConvergeControllerRequirements &
  PuniInfraTestRecordsRequirements &
  PuniHostMemoryRequirements &
  PuniK9sSessionRequirements;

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
    hostState: () => requirements.hostState,
    clock: () => requirements.clock,
    ids: () => requirements.ids,
    traceSender: () => requirements.traceSender,
    timers: () => requirements.timers,
    attachedSessions: () => requirements.attachedSessions,
    testServiceHost: () => requirements.testServiceHost,
    testServicesNamespace: () => requirements.testServicesNamespace,
  })
  .verifyGraphAtCompileTime() satisfies void;
