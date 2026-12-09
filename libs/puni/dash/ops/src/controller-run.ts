import { join } from 'node:path';
import type { PuniAppliedMachine } from '@puni-monorepo/shared-converge';

/** As much of a finished process as the confirmation reads. */
type ConfirmOutcome =
  | { readonly kind: 'exited'; readonly exitCode: number | null; readonly stdout: string }
  | { readonly kind: 'unstarted'; readonly reason: string };

export function controllerContainerOf(node: string): string {
  return `puni-converge-${node}`;
}

export const agentSocketInContainer = '/run/puni/ssh-agent.sock';

// SSH checks the pinned key under this alias, so a host certificate, which names the node's own
// host, would not verify: converge pins plain keys only, and none of its nodes uses a certificate.
const pinnedKeyAlias = 'puni-pinned';

/** The only host keys a play trusts: those pinned when its run first reached the machine. */
export function pinnedKnownHostsText(machine: PuniAppliedMachine): string {
  return machine.knownHosts
    .map((entry) =>
      entry.startsWith('@')
        ? entry.replace(' ', ` ${pinnedKeyAlias} `)
        : `${pinnedKeyAlias} ${entry}`,
    )
    .map((line) => `${line}\n`)
    .join('');
}

/**
 * One play's SSH configuration, read with -F: the alias goes to the pinned machine and key, and
 * no host, jump hosts included, forwards the agent or shares a connection. The test VMs' key
 * reaches a test VM; the owner's agent socket alone an agentproxy node; the user's own
 * configuration, included last, any other real node and every jump host.
 */
export function playSshConfigText(play: {
  readonly alias: string;
  readonly machine: PuniAppliedMachine;
  readonly reach: { readonly testVms: string } | { readonly agent: boolean };
}): string {
  const { alias, machine, reach } = play;
  const lines = [
    'Host *',
    '  ForwardAgent no',
    '  ControlMaster no',
    '  ControlPath none',
    '  ControlPersist no',
    'agent' in reach && reach.agent
      ? `  IdentityAgent ${agentSocketInContainer}`
      : '  IdentityAgent none',
    `Host ${alias}`,
    `  HostName ${machine.address}`,
    `  Port ${String(machine.port)}`,
    `  User ${machine.user}`,
    ...(machine.jump === undefined
      ? ['  ProxyJump none', '  ProxyCommand none']
      : [`  ProxyJump ${machine.jump}`]),
    `  HostKeyAlias ${pinnedKeyAlias}`,
    '  UserKnownHostsFile /puni/known_hosts',
    '  GlobalKnownHostsFile /dev/null',
    '  StrictHostKeyChecking yes',
    '  UpdateHostKeys no',
    '  CheckHostIP no',
    ...('testVms' in reach
      ? [`  IdentityFile ${join(reach.testVms, 'id_ed25519')}`, '  IdentitiesOnly yes']
      : ['Host *', '  Include /home/controller/.ssh/config']),
  ];
  return `${lines.join('\n')}\n`;
}

/** Ansible's own SSH arguments, set as an extra var, which nothing a playbook sets outranks. */
export function playSshArguments(sharing: boolean): string {
  return [
    '-F /puni/ssh_config',
    sharing
      ? '-C -o ControlMaster=auto -o ControlPersist=60s'
      : '-o ControlMaster=no -o ControlPath=none',
  ].join(' ');
}

/**
 * After a live play, `infra/ansible/controller/confirm` keeps a change the play made to SSH or the
 * firewall only if fresh logins work; the node reverts it otherwise. It reaches the node as the
 * play did, through the play's SSH configuration; on a test VM the VMs' jump key, when there is
 * one, lets it check the bastion's forwards.
 */
export function confirmRun(play: {
  readonly alias: string;
  readonly user: string;
  readonly changeId: string;
  readonly jumpKey: string;
}): { readonly env: Readonly<Record<string, string>>; readonly command: readonly string[] } {
  const { alias, user, changeId, jumpKey } = play;
  const args = ['-F /puni/ssh_config', ...(jumpKey === '' ? [] : [`-i ${jumpKey}`])];
  return {
    env: { PUNI_SSH_ARGS: args.join(' ') },
    command: ['controller/confirm', alias, user, changeId],
  };
}

/** A change id the node's `puni-guard` accepts: letters, digits and `-`. */
export function changeIdOf(node: string, stamp: string): string {
  return `${node}-${stamp}`.replaceAll(/[^A-Za-z0-9-]/gu, '-').slice(0, 64);
}

/** Why a change was not confirmed, from what `confirm` printed last; undefined when it was kept. */
export function unconfirmedReason(done: ConfirmOutcome): string | undefined {
  if (done.kind === 'unstarted') return `the confirmation could not start: ${done.reason}`;
  if (done.exitCode === 0) return undefined;
  const last = done.stdout.trim().split('\n').at(-1) ?? '';
  return last === ''
    ? `the confirmation exited ${String(done.exitCode)} without saying why; the node's timer reverts the change`
    : last;
}

/** Runs `confirm` after a live play: the reason the change was not kept, or undefined when it was. */
export async function keptOrWhy<Outcome extends ConfirmOutcome>(confirm: {
  readonly container: Omit<Parameters<typeof controllerArguments>[0], 'env' | 'command'>;
  readonly play: Parameters<typeof confirmRun>[0];
  readonly run: (argv: readonly string[]) => Promise<Outcome>;
  readonly log: (done: Outcome) => string;
}): Promise<string | undefined> {
  const done = await confirm.run(
    controllerArguments({ ...confirm.container, ...confirmRun(confirm.play) }),
  );
  const reason = unconfirmedReason(done);
  return reason === undefined
    ? undefined
    : `the change to SSH or the firewall was not kept: ${reason}; see ${confirm.log(done)}`;
}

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
