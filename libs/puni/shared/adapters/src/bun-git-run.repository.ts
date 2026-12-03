import type { ProcessOutcome, ProcessRunner } from '@puni-monorepo/shared-ports';

/** What a git run printed, or why it failed. */
export type GitRun = { readonly stdout: string } | { readonly failure: string };

/**
 * The variables of `git rev-parse --local-env-vars` that point git at a repository, unset: git sets
 * them for a hook, where they would turn a run in another directory to the hook's repository. The
 * rest of that list is configuration, such as the hooks a run's sandbox asks for, and is kept.
 */
export const unpointed = {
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

/** Starts git with `args` in `root`, its repository found from there alone, with `env` added. */
export function startGit(
  processRunner: ProcessRunner,
  root: string,
  args: readonly string[],
  env: Readonly<Record<string, string>> = {},
): ProcessOutcome {
  return processRunner.run(['git', ...args], { cwd: root, env: { ...unpointed, ...env } });
}

/** `text` without the users and passwords of its URLs, which git and hooks may print. */
export const hideCredentials = (text: string): string =>
  text.replace(/([a-z][a-z0-9+.-]*:\/\/)[^/?#\s'"]*@/giu, '$1');

/** What a git run of `args` that ended as `outcome` printed, or why it failed. */
export function readRun(args: readonly string[], outcome: ProcessOutcome): GitRun {
  if (outcome.kind === 'unstarted') return { failure: `git could not run: ${outcome.reason}` };
  if (outcome.exitCode !== 0) {
    const reason = hideCredentials(outcome.stderr.trim().split('\n')[0] ?? '');
    return { failure: `git ${args[0] ?? ''} exited ${String(outcome.exitCode)}: ${reason}` };
  }
  return { stdout: outcome.stdout };
}
