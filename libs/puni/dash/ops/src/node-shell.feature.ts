import {
  type PuniCheckoutFiles,
  type PuniCheckoutFilesResource,
  explainDefect,
  type PuniRepositoryRegistryResource,
} from '@puni-monorepo/shared-checkout';
import type {
  PuniNodeInventoryResource,
  PuniNodeShell,
  PuniNodeShellOutcome,
  PuniOpsNode,
  PuniRemoteShellResource,
} from './contract';
import { PuniNodeUnknown, opsDefects } from './failures';
import { k3sServerRole } from './nodes';

export function createNodeShell({
  checkoutRegistry,
  checkoutFiles,
  nodeInventory,
  remoteShell,
}: {
  checkoutRegistry: PuniRepositoryRegistryResource;
  checkoutFiles: PuniCheckoutFilesResource;
  nodeInventory: PuniNodeInventoryResource;
  remoteShell: PuniRemoteShellResource;
}): PuniNodeShell {
  const runOn = (
    cwd: string,
    select: (records: PuniCheckoutFiles) => PuniOpsNode,
    command: readonly string[],
  ): PuniNodeShellOutcome => {
    let node;
    try {
      const records = checkoutRegistry.resolve(checkoutRegistry.locate(cwd), 'system-records');
      node = select(checkoutFiles.open(records.root, records.type));
    } catch (caught) {
      if (caught instanceof PuniNodeUnknown) return { kind: 'refused', reason: caught.message };
      const reason = explainDefect(caught, opsDefects);
      if (reason === undefined) throw caught;
      return { kind: 'defective', reason, cause: caught };
    }
    return remoteShell.run(node.ssh, command, cwd);
  };
  return {
    open: (cwd, name, command) => runOn(cwd, (files) => nodeInventory.find(files, name), command),
    runKubectl: (cwd, args) =>
      runOn(cwd, (files) => nodeInventory.findByRole(files, k3sServerRole), [
        'k3s',
        'kubectl',
        ...args,
      ]),
  };
}
