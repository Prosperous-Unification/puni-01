import { DiBag } from 'di-bag';
import { createCertificates } from './certificates.resource';
import { createConvergeController } from './converge-controller.resource';
import { createConvergeHost } from './converge.feature';
import { createNodeInventory } from './node-inventory.resource';
import { createNodeShell } from './node-shell.feature';
import { createOpsServices } from './ops-services.feature';
import { createRemoteShell } from './remote-shell.resource';
import { createTestVms } from './test-vms.resource';

/**
 * The services of `puni dash ops`, and the host the `converge` workflow runs over; the host
 * supplies the checkout resources, the call's workflows and the ports the resources name.
 */
export const dashOpsModule = DiBag.createBuilder()
  .withServices({
    nodeInventory: createNodeInventory,
    remoteShell: createRemoteShell,
    testVms: createTestVms,
    certificates: createCertificates,
  })
  .withServices({ convergeController: createConvergeController })
  .withServices({ nodeShell: createNodeShell, dashOpsConvergeHost: createConvergeHost })
  .withServices({ dashOpsServices: createOpsServices })
  .buildModule({
    exportedServiceKeys: ['dashOpsServices', 'dashOpsConvergeHost'],
    moduleLabel: 'puni-dash-ops',
  });
