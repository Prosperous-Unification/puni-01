import { DiBag } from 'di-bag';
import { createNodeInventory } from './node-inventory.resource';
import { createNodeShell } from './node-shell.feature';
import { createOpsServices } from './ops-services.feature';
import { createRemoteShell } from './remote-shell.resource';

/** The services of `puni dash ops`; the host supplies the checkout resources and `processRunner`. */
export const dashOpsModule = DiBag.createBuilder()
  .withServices({ nodeInventory: createNodeInventory, remoteShell: createRemoteShell })
  .withServices({ nodeShell: createNodeShell })
  .withServices({ dashOpsServices: createOpsServices })
  .buildModule({
    exportedServiceKeys: ['dashOpsServices'],
    moduleLabel: 'puni-dash-ops',
  });
