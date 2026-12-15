import { DiBag } from 'di-bag';
import { createCertificates } from './certificates.resource';
import { createConvergeController } from './converge-controller.resource';
import { createConvergeHost } from './converge.feature';
import { createDashOpsServices, createDashboards } from './dashboard/dashboard.feature';
import { createDashboardReach } from './dashboard/dashboard-reach.resource';
import { createInfraTestRecords } from './infra-test-records.resource';
import { createNodeInventory } from './node-inventory.resource';
import { createNodeShell } from './node-shell.feature';
import { createOpsServices } from './ops-services.feature';
import { createRemoteShell } from './remote-shell.resource';
import { createTestVms } from './test-vms.resource';

export const dashOpsModule = DiBag.createBuilder()
  .withServices({
    nodeInventory: createNodeInventory,
    remoteShell: createRemoteShell,
    testVms: createTestVms,
    certificates: createCertificates,
    infraTestRecords: createInfraTestRecords,
    dashboardReach: createDashboardReach,
  })
  .withServices({ convergeController: createConvergeController })
  .withServices({
    nodeShell: createNodeShell,
    dashOpsConvergeHost: createConvergeHost,
    dashboards: createDashboards,
  })
  .withServices({ opsServices: createOpsServices })
  .withServices({ dashOpsServices: createDashOpsServices })
  .buildModule({
    exportedServiceKeys: ['dashOpsServices', 'dashOpsConvergeHost'],
    moduleLabel: 'puni-dash-ops',
  });
