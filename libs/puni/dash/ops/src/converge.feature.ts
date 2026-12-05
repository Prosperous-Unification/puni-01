import { isAbsolute, join, resolve } from 'node:path';
import type {
  CheckoutFilesResource,
  RepositoryRegistryResource,
} from '@puni-monorepo/shared-checkout';
import { ansibleDirectoryOf } from './ansible-directory';
import type {
  ConvergeControllerResource,
  ConvergeHost,
  ConvergeTarget,
  NodeInventoryResource,
  SshAccess,
  TestVmsResource,
} from './contract';
import { NodeTypeMissing } from './failures';

/**
 * The {@link ConvergeHost}. A node of the records repository's inventory is reached through the
 * operator's own SSH configuration; a test VM through the test VMs' one. Each read of a node reads
 * its inventory again, and asks `ssh -G` again where its alias points. The playbooks are those of
 * `infra/ansible` in the repository the call works in. A relative vars file is read from the
 * call's workspace root.
 */
export function createConvergeHost({
  checkoutRegistry,
  checkoutFiles,
  nodeInventory,
  testVms,
  convergeController,
  clock,
}: {
  readonly checkoutRegistry: RepositoryRegistryResource;
  readonly checkoutFiles: CheckoutFilesResource;
  readonly nodeInventory: NodeInventoryResource;
  readonly testVms: TestVmsResource;
  readonly convergeController: ConvergeControllerResource;
  readonly clock: { now(): Date };
}): ConvergeHost {
  const accessOf = (target: ConvergeTarget): SshAccess =>
    target.inventory === 'test-vms' ? { config: join(testVms.directory(), 'ssh_config') } : {};
  const playOf = (
    target: ConvergeTarget,
    node: { name: string; type: string; ssh: string },
    root: string,
  ) => {
    const vars =
      target.vars === undefined || isAbsolute(target.vars)
        ? target.vars
        : resolve(root, target.vars);
    return {
      ansible: ansibleDirectoryOf(checkoutRegistry, checkoutFiles, root),
      node: { name: node.name, type: node.type, ssh: node.ssh },
      access: accessOf(target),
      ...(vars === undefined ? {} : { vars }),
    };
  };
  return {
    collector: () => convergeController.collector(),
    node(target, env) {
      return Promise.resolve().then(() => {
        let found;
        if (target.inventory === 'test-vms') {
          found = nodeInventory.findTestVm(testVms.directory(), target.node);
        } else {
          const records = checkoutRegistry.resolve(
            checkoutRegistry.locate(env.workspace.root),
            'system-records',
          );
          found = nodeInventory.find(checkoutFiles.open(records.root, records.type), target.node);
        }
        if (found.type === undefined) {
          throw new NodeTypeMissing({ details: { name: found.name } });
        }
        return {
          name: found.name,
          type: found.type,
          test: found.test === true,
          ssh: found.ssh,
          address: convergeController.address(found.ssh, accessOf(target)),
        };
      });
    },
    prepare: (target, node, env) =>
      Promise.resolve().then(() => {
        convergeController.check(playOf(target, node, env.workspace.root));
      }),
    play: (target, node, mode, telemetry, env) =>
      Promise.resolve().then(() =>
        convergeController.play(playOf(target, node, env.workspace.root), mode, telemetry),
      ),
    send: (endpoint, body) =>
      Promise.resolve().then(() => {
        convergeController.send(endpoint, body);
      }),
    now: () => clock.now(),
  };
}
