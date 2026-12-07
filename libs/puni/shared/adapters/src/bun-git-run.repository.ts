import type { PuniOrFailure } from '@puni-monorepo/shared-failures';
import type { PuniProcessOutcome, PuniProcessRunner } from '@puni-monorepo/shared-ports';
import type { PuniProcessExit } from './bun-process-runner.repository';

/** What a git run printed, or why it failed. */
export type PuniGitRunResult = PuniOrFailure<{ readonly stdout: string }>;

/**
 * The variables of `git rev-parse --local-env-vars` that point git at a repository, unset: git sets
 * them for a hook, where they would turn a run in another directory to the hook's repository. The
 * rest of that list is configuration, such as the hooks a run's sandbox asks for, and is kept.
 */
export const gitRepositoryPointerEnvUnset = {
  GIT_ALTERNATE_OBJECT_DIRECTORIES: undefined,
  GIT_COMMON_DIR: undefined,
  GIT_CONFIG: undefined,
  GIT_DIR: undefined,
  GIT_GRAFT_FILE: undefined,
  GIT_IMPLICIT_WORK_TREE: undefined,
  GIT_INDEX_FILE: undefined,
  GIT_NO_REPLACE_OBJECTS: undefined,
  GIT_OBJECT_DIRECTORY: undefined,
  GIT_PREFIX: undefined,
  GIT_REPLACE_REF_BASE: undefined,
  GIT_SHALLOW_FILE: undefined,
  GIT_WORK_TREE: undefined,
};

/**
 * What every run of git puni starts has: no {@link gitRepositoryPointerEnvUnset} variable, the C locale, so git's
 * words are the ones puni reads, no optional lock, so a read never takes the index's lock from
 * another git, and no prompt.
 */
export const gitDefaults = {
  ...gitRepositoryPointerEnvUnset,
  LC_ALL: 'C',
  GIT_OPTIONAL_LOCKS: '0',
  GIT_TERMINAL_PROMPT: '0',
};

/** Starts git with `args` in `root`, as {@link gitDefaults} says, with `env` added. */
export function startGit(
  processRunner: PuniProcessRunner,
  root: string,
  args: readonly string[],
  env: Readonly<Record<string, string>> = {},
): PuniProcessOutcome {
  return processRunner.run(['git', ...args], { cwd: root, env: { ...gitDefaults, ...env } });
}

/** How long one run of git may take, in milliseconds, before it is killed: ten minutes. */
export const gitTimeLimit = 600_000;

/**
 * Runs git with `args` in `directory`, as {@link gitDefaults} says, with `env` added. A run that
 * outlasts `timeLimit` milliseconds is killed, and answers exit code 124 with a reason naming it.
 * Its output is trimmed.
 */
export function runGit(
  directory: string,
  args: readonly string[],
  env: Readonly<Record<string, string>> = {},
  timeLimit: number = gitTimeLimit,
): PuniProcessExit {
  const run = Bun.spawnSync(['git', '-C', directory, ...args], {
    env: { ...process.env, ...gitDefaults, ...env },
    stdout: 'pipe',
    stderr: 'pipe',
    timeout: timeLimit,
    killSignal: 'SIGKILL',
  });
  if (run.exitedDueToTimeout === true) {
    const seconds = String(timeLimit / 1000);
    return { code: 124, stdout: '', stderr: `git ${args.join(' ')} was killed after ${seconds} s` };
  }
  return {
    code: run.exitCode,
    stdout: run.stdout.toString().trim(),
    stderr: run.stderr.toString().trim(),
  };
}

/**
 * Runs git as {@link runGit} does, but without holding this process's event loop, so its timers,
 * such as a lease's heartbeat, keep firing while git runs. Git runs in a process group of its own,
 * and a run that outlasts `timeLimit` has the whole group killed, the hooks and helpers git started
 * with it, so none of them keeps the run waiting on its output.
 *
 * @throws Error when git cannot be started at all.
 */
export async function runGitAwaited(
  directory: string,
  args: readonly string[],
  env: Readonly<Record<string, string>> = {},
  timeLimit: number = gitTimeLimit,
): Promise<PuniProcessExit> {
  let child;
  try {
    child = Bun.spawn(['git', '-C', directory, ...args], {
      env: { ...process.env, ...gitDefaults, ...env },
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
      detached: true,
    });
  } catch (cause) {
    throw new Error('git could not be started; is it on the PATH?', { cause });
  }
  const { pid } = child;
  const ended = { late: false };
  const timer = setTimeout(() => {
    ended.late = true;
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {
      // The group ended between the limit and the kill.
    }
  }, timeLimit);
  try {
    const [stdout, stderr, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    if (ended.late) {
      const seconds = String(timeLimit / 1000);
      return {
        code: 124,
        stdout: '',
        stderr: `git ${args.join(' ')} was killed after ${seconds} s`,
      };
    }
    return { code, stdout: stdout.trim(), stderr: stderr.trim() };
  } finally {
    clearTimeout(timer);
  }
}

/** `text` without the users and passwords of its URLs, which git and hooks may print. */
export const hideCredentials = (text: string): string =>
  text.replace(/([a-z][a-z0-9+.-]*:\/\/)[^/?#\s'"]*@/giu, '$1');

/** What a git run of `args` that ended as `outcome` printed, or why it failed. */
export function readRun(args: readonly string[], outcome: PuniProcessOutcome): PuniGitRunResult {
  if (outcome.kind === 'unstarted') return { failure: `git could not run: ${outcome.reason}` };
  if (outcome.exitCode !== 0) {
    const reason = hideCredentials(outcome.stderr.trim().split('\n')[0] ?? '');
    return { failure: `git ${args[0] ?? ''} exited ${String(outcome.exitCode)}: ${reason}` };
  }
  return { stdout: outcome.stdout };
}
