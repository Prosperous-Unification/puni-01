import { join } from 'node:path';
import type { PuniProcessRunner } from '@puni-monorepo/shared-ports';
import { sha256 } from '@puni-monorepo/shared-workflow';
import type {
  PuniAppliedMachine,
  PuniConvergeNode,
  PuniConvergeTarget,
  PuniSshTarget,
} from '@puni-monorepo/shared-converge';
import type { PuniTestVmsResource } from './contract';
import { readKnownHost, readSshTarget } from './ssh-target';

export type PuniPinnedMachine =
  { readonly machine: PuniAppliedMachine } | { readonly refused: string };

/** Pins the machine a node's alias leads to by the host keys SSH will hold the connection to. */
export function createMachinePins({
  processRunner,
  testVms,
  sshSettings,
}: {
  readonly processRunner: PuniProcessRunner;
  readonly testVms: Pick<PuniTestVmsResource, 'directory'>;
  readonly sshSettings: (alias: string, inventory: PuniConvergeTarget['inventory']) => string;
}) {
  const hostKeysOf = (host: string, files: readonly string[]): string[] =>
    files.flatMap((file) => {
      const known = processRunner.run(['ssh-keygen', '-F', host, '-f', file], { cwd: '/' });
      return known.kind === 'exited'
        ? known.stdout
            .split('\n')
            .filter((line) => line.trim() !== '' && !line.startsWith('#'))
            .map((line) => line.split(' ').slice(1, 3).join(' '))
        : [];
    });

  const pinOf = (target: PuniSshTarget, keys: readonly string[]): PuniAppliedMachine => ({
    ...target,
    hostKey: sha256(keys.toSorted().join('\n')),
  });

  const testTargetOf = (node: PuniConvergeNode, inventory: PuniConvergeTarget['inventory']) =>
    readSshTarget(node.ssh, sshSettings(node.ssh, inventory));

  // A test machine is pinned in the test VMs' known hosts, a real node in the user's own.
  const machineOf = (
    node: PuniConvergeNode,
    inventory: PuniConvergeTarget['inventory'],
  ): PuniPinnedMachine => {
    if (node.isTestMachine) {
      const read = testTargetOf(node, inventory);
      if ('refused' in read) return read;
      const { target } = read;
      const host =
        target.port === 22 ? target.address : `[${target.address}]:${String(target.port)}`;
      const keys = hostKeysOf(host, [join(testVms.directory(), 'known_hosts')]);
      if (keys.length === 0) {
        return {
          refused: `the test VMs' known hosts hold no host key for ${host}; puni dash ops vm up learns it`,
        };
      }
      return { machine: pinOf(target, keys) };
    }
    const read = readKnownHost(node.ssh, sshSettings(node.ssh, inventory));
    if ('refused' in read) return read;
    const keys = hostKeysOf(read.host, read.files);
    if (keys.length === 0) {
      return {
        refused: `your known hosts (${read.files.join(', ')}) hold no host key for ${read.host}, where the SSH alias ${node.ssh} leads; connect to it once with ssh and check the key it shows`,
      };
    }
    return { machine: pinOf(read.target, keys) };
  };

  return { testTargetOf, machineOf };
}
