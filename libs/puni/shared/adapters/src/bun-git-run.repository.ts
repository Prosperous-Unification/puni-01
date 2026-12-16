import type { PuniOrFailure } from '@puni-monorepo/shared-failures';
import type { PuniProcessOutcome, PuniProcessRunner } from '@puni-monorepo/shared-ports';
import type { PuniProcessExit } from './bun-process-runner.repository';
import { PuniToolFailed } from './failures';
import { corj, errnoOf } from '@puni-monorepo/shared-failures';

export type PuniGitRunResult = PuniOrFailure<{ readonly stdout: string }>;

/** Git sets these for a hook, where they would point a run elsewhere at the hook's repository. */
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
 * The configuration a caller's environment lays over every repository (`git -c`, and
 * GIT_CONFIG_COUNT with its GIT_CONFIG_KEY_n / GIT_CONFIG_VALUE_n, which git reads only up to the
 * count). Puni's own runs keep it, since a run sandbox names its hooks this way; a test fixture
 * unsets it, so its git reads only the fixture's configuration.
 */
export const gitCallerConfigEnvUnset = {
  GIT_CONFIG_COUNT: undefined,
  GIT_CONFIG_PARAMETERS: undefined,
};

/** The C locale, so git's words are those puni reads; no optional lock, so reads never take it. */
export const gitDefaults = {
  ...gitRepositoryPointerEnvUnset,
  LC_ALL: 'C',
  GIT_OPTIONAL_LOCKS: '0',
  GIT_TERMINAL_PROMPT: '0',
};

export function startGit(
  processRunner: PuniProcessRunner,
  root: string,
  args: readonly string[],
  env: Readonly<Record<string, string>> = {},
): PuniProcessOutcome {
  return processRunner.run(['git', ...args], { cwd: root, env: { ...gitDefaults, ...env } });
}

/** In milliseconds. */
export const gitTimeLimit = 600_000;

/** One outlasting `timeLimit` milliseconds is killed and exits 124. */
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

/** Holds no event loop, so timers keep firing; a timeout kills git's whole process group. */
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
    throw new PuniToolFailed({
      details: { tool: 'git', reason: 'git could not be started; is it on the PATH?' },
      cause,
    });
  }
  const { pid } = child;
  const ended = { late: false };
  const timer = setTimeout(() => {
    ended.late = true;
    try {
      process.kill(-pid, 'SIGKILL');
    } catch (cause) {
      // The group ended between the limit and the kill.
      if (errnoOf(cause) !== 'ESRCH') throw cause;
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

export const hideCredentials = (text: string): string =>
  text.replace(/([a-z][a-z0-9+.-]*:\/\/)[^/?#\s'"]*@/giu, '$1');

export function readRun(args: readonly string[], outcome: PuniProcessOutcome): PuniGitRunResult {
  if (outcome.kind === 'unstarted') return { failure: `git could not run: ${outcome.reason}` };
  if (outcome.exitCode !== 0) {
    const reason = corj.scrubText(hideCredentials(outcome.stderr.trim().split('\n')[0] ?? ''));
    return { failure: `git ${args[0] ?? ''} exited ${String(outcome.exitCode)}: ${reason}` };
  }
  return { stdout: outcome.stdout };
}
