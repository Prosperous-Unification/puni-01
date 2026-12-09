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
  const route = [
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
  ];
  const lines = [
    'Host *',
    '  ForwardAgent no',
    '  ControlMaster no',
    '  ControlPath none',
    '  ControlPersist no',
    'agent' in reach && reach.agent
      ? `  IdentityAgent ${agentSocketInContainer}`
      : '  IdentityAgent none',
    // The confirmation's logins as other users: the same route and host key, and only the key
    // chosen for each login, so the user's own key for the alias is never offered for them.
    `Host ${loginAliasOf(alias)}`,
    ...route,
    '  IdentitiesOnly yes',
    `Host ${alias}`,
    ...route,
    ...('testVms' in reach
      ? [`  IdentityFile ${join(reach.testVms, 'id_ed25519')}`, '  IdentitiesOnly yes']
      : [
          // An agentproxy node gets the user's config and known_hosts but no key file, so an
          // alias naming one with IdentitiesOnly would offer no key; the agent's keys are offered.
          ...('agent' in reach && reach.agent ? ['  IdentitiesOnly no'] : []),
          'Host *',
          '  Include /home/controller/.ssh/config',
        ]),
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

// The name in a play's ssh_config that reaches the node as the alias does, offering no key itself.
export const loginAliasOf = (alias: string) => `${alias}.puni-login`;

/**
 * `infra/ansible/controller/confirm` by the play's own SSH configuration: each login by the key
 * the node lists for it, from the key directories (or the agent), and each forward checked
 * against the host keys in `jumpKnownHosts`. With `revert`, the node reverts the change instead.
 */
export function confirmRun(play: {
  readonly alias: string;
  readonly changeId: string;
  readonly keys: readonly string[];
  readonly agent: boolean;
  readonly jumpKnownHosts: string;
  readonly revert: boolean;
}): { readonly env: Readonly<Record<string, string>>; readonly command: readonly string[] } {
  const { alias, changeId } = play;
  return {
    env: {
      PUNI_SSH_ARGS: '-F /puni/ssh_config',
      PUNI_LOGIN_HOST: loginAliasOf(alias),
      PUNI_KEYS: play.keys.join(':'),
      PUNI_JUMP_KNOWN_HOSTS: play.jumpKnownHosts,
      ...(play.agent ? { SSH_AUTH_SOCK: agentSocketInContainer } : {}),
    },
    command: ['controller/confirm', ...(play.revert ? ['--revert'] : []), alias, changeId],
  };
}

// The stamp is kept whole and the node's name shortened, so two plays never share an id.
export function changeIdOf(node: string, stamp: string): string {
  const clean = (text: string) => text.replaceAll(/[^A-Za-z0-9-]/gu, '-');
  const suffix = clean(stamp).slice(-48);
  return `${clean(node).slice(0, 63 - suffix.length)}-${suffix}`;
}

// Why a change was not kept, from confirm's last line; undefined when it was.
export function unconfirmedReason(done: ConfirmOutcome): string | undefined {
  if (done.kind === 'unstarted') return `the confirmation could not start: ${done.reason}`;
  if (done.exitCode === 0) return undefined;
  const last = done.stdout.trim().split('\n').at(-1) ?? '';
  return last === ''
    ? `the confirmation exited ${String(done.exitCode)} without saying why; the node's timer reverts the change`
    : last;
}

/**
 * After a live play that succeeded, `beforeConfirm` (which refuses by throwing, leaving the node's
 * timer to revert) and then confirm: why the change was not kept, or undefined. After one that
 * failed, confirm --revert: what became of its change.
 */
export async function keptOrWhy<Outcome extends ConfirmOutcome>(confirm: {
  readonly container: Omit<Parameters<typeof controllerArguments>[0], 'env' | 'command'>;
  readonly play: Omit<Parameters<typeof confirmRun>[0], 'revert'>;
  readonly playFailed: boolean;
  readonly beforeConfirm: () => void;
  readonly run: (argv: readonly string[]) => Promise<Outcome>;
  readonly log: (done: Outcome) => string;
}): Promise<string | undefined> {
  const revert = confirm.playFailed;
  if (!revert) confirm.beforeConfirm();
  const done = await confirm.run(
    controllerArguments({ ...confirm.container, ...confirmRun({ ...confirm.play, revert }) }),
  );
  const reason = unconfirmedReason(done);
  if (revert) {
    const said = done.kind === 'exited' ? done.stdout.trim().split('\n').at(-1) : undefined;
    return reason === undefined
      ? `its change to SSH or the firewall is not kept (${said ?? 'reverted'})`
      : `its change to SSH or the firewall was not reverted: ${reason}; see ${confirm.log(done)}`;
  }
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
