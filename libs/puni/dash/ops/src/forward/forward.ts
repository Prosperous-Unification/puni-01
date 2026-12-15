import { join } from 'node:path';
import type { PuniOpsNode } from '../contract';
import { quoteForPosixShell } from '../nodes';

/** One `-L` forward: the local end is always loopback, so nothing off this host reaches it. */
export interface PuniLocalForward {
  readonly localPort: number;
  /** As the node sees it: `127.0.0.1` for its own k3s API, a service address for the dashboard. */
  readonly remoteHost: string;
  readonly remotePort: number;
}

/** What `ssh -O check` gave, as a process runner reports it; only its exit and stderr are read. */
export type PuniControlCheckOutcome =
  | { readonly kind: 'exited'; readonly exitCode: number | null; readonly stderr: string }
  | { readonly kind: 'unstarted' };

/**
 * `absent` only when ssh confirms the control socket is missing or refuses connections; any other
 * answer is `unknown`, since a master that may still hold the port must not be taken for gone.
 */
export type PuniMasterState = 'alive' | 'absent' | 'unknown';

/**
 * The SSH destination words of a node. A test VM's alias resolves only in the test VMs' own
 * `ssh_config`, so with `testVmsDirectory` (that of `puni dash ops vm up`) ssh reads that file, as
 * converge does; without it the alias resolves as `puni dash ops node ssh` resolves it, its jump
 * host included.
 */
export function destinationOf(
  node: Pick<PuniOpsNode, 'ssh'>,
  testVmsDirectory?: string,
): readonly string[] {
  if (testVmsDirectory === undefined) return [node.ssh];
  return ['-F', join(testVmsDirectory, 'ssh_config'), node.ssh];
}

/** `127.0.0.1:LOCAL:HOST:REMOTE`, an IPv6 host in brackets so its colons are not read as fields. */
export function localForwardArgument({
  localPort,
  remoteHost,
  remotePort,
}: PuniLocalForward): string {
  const host = remoteHost.includes(':') ? `[${remoteHost}]` : remoteHost;
  return `127.0.0.1:${String(localPort)}:${host}:${String(remotePort)}`;
}

/**
 * Starts a background control master holding the forward. `ExitOnForwardFailure` makes ssh exit
 * non-zero when it cannot listen, rather than run without the forward; `ServerAliveInterval`
 * ends it when the node stops answering.
 */
export function controlMasterArguments(
  socket: string,
  destination: readonly string[],
  forward: PuniLocalForward,
): readonly string[] {
  return [
    'ssh',
    '-f',
    '-N',
    '-M',
    '-S',
    socket,
    '-o',
    'ExitOnForwardFailure=yes',
    '-o',
    'ServerAliveInterval=30',
    '-L',
    localForwardArgument(forward),
    ...destination,
  ];
}

/** Each word after `--` is quoted: SSH joins them with spaces for the remote shell. */
export function controlQueryArguments(
  socket: string,
  destination: readonly string[],
  command: readonly string[],
): readonly string[] {
  return ['ssh', '-S', socket, ...destination, '--', ...command.map(quoteForPosixShell)];
}

export function controlExitArguments(
  socket: string,
  destination: readonly string[],
): readonly string[] {
  return ['ssh', '-S', socket, '-O', 'exit', ...destination];
}

/** Confirms a close: after `-O exit` the master is gone only once this reads as `absent`. */
export function controlCheckArguments(
  socket: string,
  destination: readonly string[],
): readonly string[] {
  return ['ssh', '-S', socket, '-O', 'check', ...destination];
}

/** ssh's words when another process took the local port between choosing it and binding it. */
export function isPortTakenFailure(stderr: string): boolean {
  return /cannot listen to port|Address already in use/u.test(stderr);
}

export function masterStateOf(outcome: PuniControlCheckOutcome): PuniMasterState {
  if (outcome.kind === 'unstarted') return 'unknown';
  if (outcome.exitCode === 0) return 'alive';
  if (outcome.exitCode === null) return 'unknown';
  return /No such file or directory|Connection refused/u.test(outcome.stderr)
    ? 'absent'
    : 'unknown';
}
