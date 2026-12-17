import type { PuniServiceTable } from '@puni-monorepo/shared-service';
import { DiBag } from 'di-bag';
import type { PuniOpsCommandSignatures, PuniTestServicesCommands } from './contract';
import { createCertificates } from './certificates.resource';
import { createConvergeController } from './converge-controller.resource';
import { createConvergeHost } from './converge.feature';
import { createHostMemory } from './host-memory.resource';
import { createInfraTestRecords } from './infra-test-records.resource';
import { createK9sSession } from './k9s/k9s-session.resource';
import { createK9sSessions } from './k9s/k9s.feature';
import { createNodeInventory } from './node-inventory.resource';
import { createNodeShell } from './node-shell.feature';
import { createOpsServices } from './ops-services.feature';
import { createRemoteShell } from './remote-shell.resource';
import { createTestServicesCommands } from './test-services.feature';
import { createTestServices } from './test-services.resource';
import { createTestVms } from './test-vms.resource';

export const dashOpsModule = DiBag.createBuilder()
  .withServices({ hostMemory: createHostMemory })
  .withServices({
    nodeInventory: createNodeInventory,
    remoteShell: createRemoteShell,
    testVms: createTestVms,
    testServices: createTestServices,
    certificates: createCertificates,
    infraTestRecords: createInfraTestRecords,
    k9sSession: createK9sSession,
  })
  .withServices({ convergeController: createConvergeController })
  .withServices({
    nodeShell: createNodeShell,
    dashOpsConvergeHost: createConvergeHost,
    k9sSessions: createK9sSessions,
    testServicesCommands: createTestServicesCommands,
  })
  .withServices({
    dashOpsServices: (
      requirements: Parameters<typeof createOpsServices>[0] & {
        readonly testServicesCommands: PuniTestServicesCommands;
      },
    ): PuniServiceTable<PuniOpsCommandSignatures> => ({
      ...createOpsServices(requirements),
      ...requirements.testServicesCommands,
    }),
  })
  .buildModule({
    exportedServiceKeys: ['dashOpsServices', 'dashOpsConvergeHost'],
    moduleLabel: 'puni-dash-ops',
  });
