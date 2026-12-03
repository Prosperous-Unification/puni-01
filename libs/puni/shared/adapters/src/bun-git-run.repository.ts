import type { ProcessOutcome } from '@puni-monorepo/shared-ports';

/** What a git run printed, or why it failed. */
export type GitRun = { readonly stdout: string } | { readonly failure: string };

/** What a git run of `args` that ended as `outcome` printed, or why it failed. */
export function readRun(args: readonly string[], outcome: ProcessOutcome): GitRun {
  if (outcome.kind === 'unstarted') return { failure: `git could not run: ${outcome.reason}` };
  if (outcome.exitCode !== 0) {
    const reason = outcome.stderr.trim().split('\n')[0] ?? '';
    return { failure: `git ${args[0] ?? ''} exited ${String(outcome.exitCode)}: ${reason}` };
  }
  return { stdout: outcome.stdout };
}
