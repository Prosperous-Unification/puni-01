import { DiBag } from 'di-bag';
import { createK3sCommand } from './k3s.command';
import { createNodeInventory } from './node-inventory.resource';
import { createK3sService, createNodeShell, createSshService } from './node-shell.feature';
import { createRemoteShell } from './remote-shell.resource';
import { createSshCommand } from './ssh.command';

/** `puni dash ops`; the host supplies the checkout resources and `processRunner`, the env. */
export const dashOpsModule = DiBag.createBuilder()
  .withServices({ nodeInventory: createNodeInventory, remoteShell: createRemoteShell })
  .withServices({ nodeShell: createNodeShell })
  .withServices({ dashOpsSshService: createSshService, dashOpsK3sService: createK3sService })
  .withServices({ dashOpsSshCommand: createSshCommand, dashOpsK3sCommand: createK3sCommand })
  .buildModule({
    exportedServiceKeys: [
      'dashOpsSshCommand',
      'dashOpsSshService',
      'dashOpsK3sCommand',
      'dashOpsK3sService',
    ],
    moduleLabel: 'puni-dash-ops',
  });
