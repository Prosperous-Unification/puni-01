import { join } from 'node:path';
import type { PuniAppliedMachine } from '@puni-monorepo/shared-converge';

export function controllerContainerOf(node: string): string {
  return `puni-converge-${node}`;
}

/** The port goes to SSH, not `ansible_port`, which roles read as the node's own SSH port. */
export function testVmSshArguments(directory: string, port: number): string {
  return [
    '-F /dev/null -o ProxyJump=none -o ProxyCommand=none -o StrictHostKeyChecking=yes',
    `-o Port=${String(port)}`,
    `-o UserKnownHostsFile=${join(directory, 'known_hosts')}`,
    `-o IdentitiesOnly=yes -i ${join(directory, 'id_ed25519')}`,
  ].join(' ');
}

/** Without `sharing`, no SSH connection outlives its use, as the owner's agentproxy run needs. */
export function realNodeSshArguments(sharing: boolean): string {
  return [
    sharing
      ? '-C -o ControlMaster=auto -o ControlPersist=60s'
      : '-o ControlMaster=no -o ControlPath=none',
    '-o StrictHostKeyChecking=yes',
  ].join(' ');
}

export const agentSocketInContainer = '/run/puni/ssh-agent.sock';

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

export const sameTarget = (one: PuniAppliedMachine, other: PuniAppliedMachine) =>
  one.address === other.address &&
  one.port === other.port &&
  one.user === other.user &&
  one.hostKey === other.hostKey;

export const describeTarget = (target: PuniAppliedMachine) =>
  `${target.user}@${target.address}:${String(target.port)} (key ${target.hostKey.slice(0, 8)})`;
