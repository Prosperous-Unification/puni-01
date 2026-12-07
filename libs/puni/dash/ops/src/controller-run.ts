import { join } from 'node:path';
import type { PuniAppliedMachine } from '@puni-monorepo/shared-converge';

/** The name of the container a node's playbook runs in; one runs at a time per node. */
export function controllerContainerOf(node: string): string {
  return `puni-converge-${node}`;
}

/**
 * The SSH arguments of a run on a test VM, whose SSH is on `port` of the address Ansible is given:
 * no SSH configuration, no jump host and no proxy command, so SSH connects there and nowhere
 * else; and only the test VMs' own key and known hosts, in `directory`, with the host key
 * required to match. The port goes to SSH, never to Ansible as `ansible_port`: a role reads that
 * as the port the node's own SSH listens on, and a test VM's port here is only forwarded to it.
 */
export function testVmSshArguments(directory: string, port: number): string {
  return [
    '-F /dev/null -o ProxyJump=none -o ProxyCommand=none -o StrictHostKeyChecking=yes',
    `-o Port=${String(port)}`,
    `-o UserKnownHostsFile=${join(directory, 'known_hosts')}`,
    `-o IdentitiesOnly=yes -i ${join(directory, 'id_ed25519')}`,
  ].join(' ');
}

/**
 * The `docker run` argument vector that runs `command` in the controller image `image` for the
 * node `node`. The container is named for the node and uses the host's network. It sees the
 * pinned playbooks `ansible` at `/work` and the run's own files `files` at `/puni`, read-only; each
 * directory of `mounts`, read-only at its own path; and `env` beside `ANSIBLE_CONFIG`.
 */
export function controllerArguments(run: {
  readonly image: string;
  readonly node: string;
  readonly ansible: string;
  readonly files: string;
  readonly mounts: readonly (readonly [string, string])[];
  readonly env: Readonly<Record<string, string>>;
  readonly command: readonly string[];
}): string[] {
  const volume = ([from, to]: readonly [string, string]) => ['--volume', `${from}:${to}:ro`];
  return [
    ...['docker', 'run', '--rm', '--name', controllerContainerOf(run.node)],
    ...['--network', 'host', '--workdir', '/work'],
    ...volume([run.ansible, '/work']),
    ...volume([run.files, '/puni']),
    ...run.mounts.flatMap(volume),
    ...Object.entries({ ANSIBLE_CONFIG: '/work/ansible.cfg', ...run.env }).flatMap(
      ([key, value]) => ['--env', `${key}=${value}`],
    ),
    run.image,
    ...run.command,
  ];
}

/** Whether `one` and `other` are the same machine: address, port, user and host keys. */
export const sameTarget = (one: PuniAppliedMachine, other: PuniAppliedMachine) =>
  one.address === other.address &&
  one.port === other.port &&
  one.user === other.user &&
  one.hostKey === other.hostKey;

/** `target` as one line, its host key shortened: `ops@127.0.0.1:2204 (key 1a2b3c4d)`. */
export const describeTarget = (target: PuniAppliedMachine) =>
  `${target.user}@${target.address}:${String(target.port)} (key ${target.hostKey.slice(0, 8)})`;
