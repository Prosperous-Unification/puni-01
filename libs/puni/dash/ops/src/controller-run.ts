import { join } from 'node:path';
import type { PuniAppliedMachine } from '@puni-monorepo/shared-converge';

/** As much of a finished process as the confirmation reads. */
type ConfirmOutcome =
  | { readonly kind: 'exited'; readonly exitCode: number | null; readonly stdout: string }
  | { readonly kind: 'unstarted'; readonly reason: string };

export function controllerContainerOf(node: string): string {
  return `puni-converge-${node}`;
}

/**
 * The port goes to SSH, not `ansible_port`, which roles read as the node's own SSH port. The play
 * reuses its connection, as Ansible does on a real server, so a change that cuts SSH off shows up
 * in the fresh logins of `confirm`, not only on a real server.
 */
export function testVmSshArguments(directory: string, port: number): string {
  return [
    '-F /dev/null -o ProxyJump=none -o ProxyCommand=none -o StrictHostKeyChecking=yes',
    `-o Port=${String(port)}`,
    `-o UserKnownHostsFile=${join(directory, 'known_hosts')}`,
    `-o IdentitiesOnly=yes -i ${join(directory, 'id_ed25519')}`,
    '-o ControlMaster=auto -o ControlPersist=60s',
  ].join(' ');
}

/**
 * After an apply, `infra/ansible/controller/confirm` keeps a change the play made to SSH or the
 * firewall only if fresh logins work; the node reverts it otherwise. The jump key, when the test
 * VMs have one, lets it check the bastion's forwards.
 */
export function confirmRun(
  target: { readonly address: string; readonly user: string },
  changeId: string,
  play: Readonly<Record<string, string>>,
  jumpKey: string,
): { readonly env: Readonly<Record<string, string>>; readonly command: readonly string[] } {
  const args = [play['ANSIBLE_SSH_ARGS'] ?? '', ...(jumpKey === '' ? [] : [`-i ${jumpKey}`])];
  return {
    env: { PUNI_SSH_ARGS: args.join(' ').trim() },
    command: ['controller/confirm', target.address, target.user, changeId],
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

/** Runs `confirm` after an apply: the reason the change was not kept, or undefined when it was. */
export async function keptOrWhy<Outcome extends ConfirmOutcome>(confirm: {
  readonly container: Omit<Parameters<typeof controllerArguments>[0], 'env' | 'command'>;
  readonly target: { readonly address: string; readonly user: string };
  readonly changeId: string;
  readonly play: Readonly<Record<string, string>>;
  readonly jumpKey: string;
  readonly run: (argv: readonly string[]) => Promise<Outcome>;
  readonly log: (done: Outcome) => string;
}): Promise<string | undefined> {
  const { target, changeId, play, jumpKey } = confirm;
  const done = await confirm.run(
    controllerArguments({ ...confirm.container, ...confirmRun(target, changeId, play, jumpKey) }),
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
