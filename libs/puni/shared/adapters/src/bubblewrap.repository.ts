import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PuniAdapterRoundRequest, PuniRoundImpediment } from '@puni-monorepo/shared-ports';

// What a confined command may write, where its agent keeps sessions it resumes, and what else it reads
// that a private /tmp would hide.
export interface PuniConfinedMounts {
  readonly writable: string;
  readonly kept: readonly string[];
  readonly readable: readonly string[];
}

/** The argv that starts `command` under the bubblewrap at `bwrap`, so it writes only `writable` and the session directories in `kept`. Its mounts go in this order: the host's root read-only, a private /dev whose null, zero and random devices open, a private /proc in which a nested sandbox maps its users, a private /tmp, then `writable` and each of `kept` read-write and each of `readable` read-only, each at its own path; later mounts lie over earlier ones, so a scratch worktree or a reply schema under /tmp stays visible. The command still reads every file the host's user can, the operator's home and any credentials in it included, and shares the host's network and processes: confinement keeps a session from writing outside them, not from reading or sending what it reads. Rounds handed out to a person or another host run unconfined and rely only on the tree check. */
export function confinedCommand(
  bwrap: string,
  command: readonly string[],
  { writable, kept, readable }: PuniConfinedMounts,
): readonly string[] {
  return [
    bwrap,
    '--ro-bind',
    '/',
    '/',
    '--dev',
    '/dev',
    '--proc',
    '/proc',
    '--tmpfs',
    '/tmp',
    '--bind',
    writable,
    writable,
    ...kept.flatMap((path) => ['--bind', path, path]),
    ...readable.flatMap((path) => ['--ro-bind', path, path]),
    '--chdir',
    writable,
    '--',
    ...command,
  ];
}

const bwrapProfile = '/etc/apparmor.d/bwrap-userns-restrict';

const nestingProblems = new Map<string, string | undefined>();

// Why a sandbox cannot start inside a session confined by `bwrap` on this host, or undefined when
// it can; tried once for each `bwrap` a process uses.
export function nestedSandboxProblem(bwrap: string): string | undefined {
  if (nestingProblems.has(bwrap)) return nestingProblems.get(bwrap);
  const writable = mkdtempSync(join(tmpdir(), 'puni-nesting-'));
  try {
    const inner = [bwrap, '--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc', '--', 'true'];
    const tried = Bun.spawnSync(
      [...confinedCommand(bwrap, inner, { writable, kept: [], readable: [] })],
      {
        stdout: 'ignore',
        stderr: 'pipe',
      },
    );
    const problem =
      tried.exitCode === 0
        ? undefined
        : `a sandbox cannot start inside a confined round on this host (${tried.stderr.toString().trim()}). On Ubuntu, AppArmor's bwrap-userns-restrict profile refuses it; as root, run: apparmor_parser -R ${bwrapProfile}`;
    nestingProblems.set(bwrap, problem);
    return problem;
  } finally {
    rmSync(writable, { recursive: true, force: true });
  }
}

// How an adapter starts its agent's command for one round.
export interface PuniAgentLaunch {
  argvOf(args: readonly string[]): readonly string[];
}

/** Starts `command` as it is, or, for a round with `confine`, under bubblewrap writable only in the round's workspace and `kept`, and reading `readable` besides (see {@link confinedCommand}); `bwrap` and `command` are looked up on `path` first, and either missing blocks the round naming it, as does a host refusing the sandbox of an agent whose `agentSandbox` is `own`. */
export function agentLaunch(
  round: Pick<PuniAdapterRoundRequest, 'confine' | 'workspace' | 'task'>,
  command: string,
  { kept, readable }: Omit<PuniConfinedMounts, 'writable'>,
  path: string | undefined,
  /** `own` when the agent runs its commands in a sandbox of its own, which must start inside this one. */
  agentSandbox: 'own' | 'none' = 'none',
): PuniAgentLaunch | { readonly blocked: PuniRoundImpediment } {
  if (round.confine === undefined) return { argvOf: (args) => [command, ...args] };
  const writable = round.workspace.directory;
  const bwrap = Bun.which('bwrap', { PATH: path ?? '' });
  if (bwrap === null) return { blocked: { kind: 'agentCommand', command: 'bwrap' } };
  const nesting = agentSandbox === 'own' ? nestedSandboxProblem(bwrap) : undefined;
  if (nesting !== undefined) {
    return {
      blocked: {
        kind: 'profile',
        task: round.task,
        problem: `${command} cannot run confined: ${nesting}`,
      },
    };
  }
  const found = Bun.which(command, { PATH: path ?? '', cwd: writable });
  if (found === null) return { blocked: { kind: 'agentCommand', command } };
  return {
    argvOf: (args) => confinedCommand(bwrap, [found, ...args], { writable, kept, readable }),
  };
}
