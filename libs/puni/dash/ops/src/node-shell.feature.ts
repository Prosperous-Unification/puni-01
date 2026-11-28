import {
  type CheckoutFiles,
  type CheckoutFilesResource,
  explainDefect,
  type RepositoryRegistryResource,
} from '@puni-monorepo/shared-checkout';
import { type Service, serviceOf } from '@puni-monorepo/shared-service';
import type {
  K3sInput,
  NodeInventoryResource,
  NodeShell,
  NodeShellOutcome,
  OpsNode,
  RemoteShellResource,
  SshInput,
} from './contract';
import { NodeUnknown, opsDefects } from './failures';
import { k3sServerRole } from './nodes';

/**
 * The {@link NodeShell}. The records checkout is the `system-records` repository beside the one
 * holding the nearest `puni.json`; its inventory names the node and the SSH alias that reaches
 * it. Once `ssh` is asked to start, its outcome is returned as it is. Before that, a node the
 * inventory does not hold is `refused`; a registry or records checkout that cannot be found, an
 * inventory that is missing, unreadable or invalid, or a role not held by exactly one node is
 * `defective`, its reason ending in `; fix: <remedy>`. Anything else propagates.
 */
export function createNodeShell({
  checkoutRegistry,
  checkoutFiles,
  nodeInventory,
  remoteShell,
}: {
  checkoutRegistry: RepositoryRegistryResource;
  checkoutFiles: CheckoutFilesResource;
  nodeInventory: NodeInventoryResource;
  remoteShell: RemoteShellResource;
}): NodeShell {
  const runOn = (
    cwd: string,
    select: (records: CheckoutFiles) => OpsNode,
    command: readonly string[],
  ): NodeShellOutcome => {
    let node;
    try {
      const records = checkoutRegistry.resolve(checkoutRegistry.locate(cwd), 'system-records');
      node = select(checkoutFiles.open(records.root, records.type));
    } catch (caught) {
      if (caught instanceof NodeUnknown) return { kind: 'refused', reason: caught.message };
      const reason = explainDefect(caught, opsDefects);
      if (reason === undefined) throw caught;
      return { kind: 'defective', reason };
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

/** The service `dash ops ssh` runs: it opens the node's shell from the call's workspace. */
export function createSshService({
  nodeShell,
}: {
  readonly nodeShell: NodeShell;
}): Service<SshInput, NodeShellOutcome> {
  return serviceOf('dash ops ssh', (root, input: SshInput) =>
    nodeShell.open(root, input.node, input.command),
  );
}

/** The service `dash ops k3s` runs: it runs `kubectl` on the k3s node from the call's workspace. */
export function createK3sService({
  nodeShell,
}: {
  readonly nodeShell: NodeShell;
}): Service<K3sInput, NodeShellOutcome> {
  return serviceOf('dash ops k3s', (root, input: K3sInput) =>
    nodeShell.runKubectl(root, input.args),
  );
}
