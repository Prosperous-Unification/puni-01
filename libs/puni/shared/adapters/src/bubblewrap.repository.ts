import type { PuniAdapterRoundRequest, PuniRoundImpediment } from '@puni-monorepo/shared-ports';

// What a confined command may write, and what else it reads that a private /tmp would hide.
export interface PuniConfinedMounts {
  readonly writable: string;
  readonly readable: readonly string[];
}

/** The argv that starts `command` under the bubblewrap at `bwrap`, so it writes only `writable`. Its mounts go in this order: the host's root read-only, a private /tmp, then `writable` read-write and each of `readable` read-only, each at its own path; later mounts lie over earlier ones, so a scratch worktree or a reply schema under /tmp stays visible. The command still reads every file the host's user can, the operator's home and any credentials in it included, and shares the host's network, processes and devices: confinement keeps a session from writing outside `writable`, not from reading or sending what it reads. Rounds handed out to a person or another host run unconfined and rely only on the tree check. */
export function confinedCommand(
  bwrap: string,
  command: readonly string[],
  { writable, readable }: PuniConfinedMounts,
): readonly string[] {
  return [
    bwrap,
    '--ro-bind',
    '/',
    '/',
    '--tmpfs',
    '/tmp',
    '--bind',
    writable,
    writable,
    ...readable.flatMap((path) => ['--ro-bind', path, path]),
    '--chdir',
    writable,
    '--',
    ...command,
  ];
}

// How an adapter starts its agent's command for one round.
export interface PuniAgentLaunch {
  argvOf(args: readonly string[]): readonly string[];
}

/** Starts `command` as it is, or, for a round with `confine`, under bubblewrap writable only in the round's workspace and reading `readable` besides (see {@link confinedCommand}); `bwrap` and `command` are looked up on `path` first, and either missing blocks the round naming it. */
export function agentLaunch(
  round: Pick<PuniAdapterRoundRequest, 'confine' | 'workspace'>,
  command: string,
  readable: readonly string[],
  path: string | undefined,
): PuniAgentLaunch | { readonly blocked: PuniRoundImpediment } {
  if (round.confine === undefined) return { argvOf: (args) => [command, ...args] };
  const writable = round.workspace.directory;
  const bwrap = Bun.which('bwrap', { PATH: path ?? '' });
  if (bwrap === null) return { blocked: { kind: 'agentCommand', command: 'bwrap' } };
  const found = Bun.which(command, { PATH: path ?? '', cwd: writable });
  if (found === null) return { blocked: { kind: 'agentCommand', command } };
  return {
    argvOf: (args) => confinedCommand(bwrap, [found, ...args], { writable, readable }),
  };
}
