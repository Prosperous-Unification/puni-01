import { corj } from '@puni-monorepo/shared-failures';
import { join } from 'node:path';
import type { PuniFileSystem, PuniProcessRunner } from '@puni-monorepo/shared-ports';
import { sha256 } from '@puni-monorepo/shared-workflow';
import type {
  PuniAppliedMachine,
  PuniConvergeNode,
  PuniConvergeTarget,
  PuniSshTarget,
} from '@puni-monorepo/shared-converge';
import type { PuniTestVmsResource } from './contract';
import { readKnownHost, readKnownHostLines, readSshTarget } from './ssh-target';

export type PuniPinnedMachine =
  { readonly machine: PuniAppliedMachine } | { readonly refused: string };

/** Pins the machine a node's alias leads to by the host keys SSH will hold the connection to. */
export function createMachinePins({
  processRunner,
  fileSystem,
  testVms,
  sshSettings,
}: {
  readonly processRunner: PuniProcessRunner;
  readonly fileSystem: PuniFileSystem;
  readonly testVms: Pick<PuniTestVmsResource, 'directory'>;
  readonly sshSettings: (alias: string, inventory: PuniConvergeTarget['inventory']) => string;
}) {
  // ssh-keygen -F exits 1 for no match; a file that is not there holds none.
  const entriesOf = (
    host: string,
    files: readonly string[],
  ): { readonly entries: readonly string[] } | { readonly refused: string } => {
    const entries: string[] = [];
    for (const file of files.filter((path) => fileSystem.exists(path))) {
      const known = processRunner.run(['ssh-keygen', '-F', host, '-f', file], { cwd: '/' });
      if (known.kind === 'unstarted') {
        return { refused: `ssh-keygen could not start: ${known.reason}` };
      }
      if (known.exitCode === 1) continue;
      if (known.exitCode !== 0) {
        return {
          refused: `ssh-keygen -F ${host} -f ${file} exited ${String(known.exitCode)}: ${corj.scrubText(known.stderr.trim())}`,
        };
      }
      const read = readKnownHostLines(known.stdout);
      if ('refused' in read) return { refused: `${file}: ${read.refused}` };
      entries.push(...read.entries);
    }
    return { entries: [...new Set(entries)].toSorted() };
  };

  // One machine is one key: a certificate authority vouches for many, and a second key may be
  // another machine's. A revoked key is never pinned, and its revocation goes with the pin.
  const pinOf = (
    where: string,
    target: PuniSshTarget,
    jump: string | undefined,
    entries: readonly string[],
  ): PuniPinnedMachine | undefined => {
    const revoked = entries.filter((entry) => entry.startsWith('@revoked '));
    const keys = entries.filter(
      (entry) => !entry.startsWith('@') && !revoked.includes(`@revoked ${entry}`),
    );
    if (keys.length > 1) {
      const named = keys.map((key) => `${key.slice(0, 40)}…`).join(', ');
      return {
        refused: `${where} hold ${String(keys.length)} host keys (${named}); converge pins one machine by one key, so keep only the node's own`,
      };
    }
    const [key] = keys;
    if (key === undefined) {
      if (entries.length === 0) return undefined;
      return {
        refused: `${where} hold no host key of the node's own that is not revoked, only a certificate authority or revoked keys; add the node's own key`,
      };
    }
    return {
      machine: {
        ...target,
        ...(jump === undefined ? {} : { jump }),
        knownHosts: [key, ...revoked],
        hostKey: sha256(key),
      },
    };
  };

  const machineOf = (
    node: PuniConvergeNode,
    inventory: PuniConvergeTarget['inventory'],
  ): PuniPinnedMachine => {
    if (node.isTestMachine) {
      const read = readSshTarget(node.ssh, sshSettings(node.ssh, inventory));
      if ('refused' in read) return read;
      const { target } = read;
      const host =
        target.port === 22 ? target.address : `[${target.address}]:${String(target.port)}`;
      const known = entriesOf(host, [join(testVms.directory(), 'known_hosts')]);
      if ('refused' in known) return known;
      return (
        pinOf(`the test VMs' known hosts, for ${host},`, target, undefined, known.entries) ?? {
          refused: `the test VMs' known hosts hold no host key for ${host}; puni dash ops vm up learns it`,
        }
      );
    }
    const read = readKnownHost(node.ssh, sshSettings(node.ssh, inventory));
    if ('refused' in read) return read;
    const known = entriesOf(read.host, read.files);
    if ('refused' in known) return known;
    const where = `your known hosts (${read.files.join(', ')}), for ${read.host},`;
    const { address, port } = read.target;
    return (
      pinOf(where, read.target, read.jump, known.entries) ?? {
        refused: `your known hosts (${read.files.join(', ')}) hold no host key for ${read.host}, where the SSH alias ${node.ssh} leads; read it with ssh-keyscan -p ${String(port)} ${address}, check it out of band, and add it`,
      }
    );
  };

  return { machineOf };
}
