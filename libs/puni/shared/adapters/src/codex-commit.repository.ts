import type { PuniAdapterRoundRequest } from '@puni-monorepo/shared-ports';
import { agentEnvironment, agentVariables } from './agent-processes.repository';
import { runAwaited } from './bun-process-runner.repository';

/** How long each git call of puni's commit, its hooks with it, may take before it is killed. */
const commitTimeoutMs = 30 * 60 * 1000;

/** Whether puni commits what a Codex `round` changes: in a worktree of puni's, when it may edit. */
export function committedByPuni(round: PuniAdapterRoundRequest): boolean {
  return round.workspace.kind === 'worktree' && round.profile.permissions.tools.edit === 'allowed';
}

/** What Codex is told when puni commits for it, so it leaves its changes for puni. */
export const commitNote =
  "Your sandbox cannot write git's data, so do not commit: leave your changes in the working tree, and puni commits them on this branch when your turn ends. Pushing and opening pull requests are not possible from your sandbox.";

/**
 * Commits every change a Codex round left in its worktree, as {@link committedByPuni} says, with
 * the run's hooks and the agent's own environment (see {@link agentEnvironment}) less its
 * credential, so the repository's own hooks judge the commit as they would the agent's and see no
 * other host variable; answers why it could not, or `undefined` when it did or had nothing to
 * commit. Codex cannot commit itself: its sandbox keeps the git directory a worktree's `.git` file
 * names read-only, however writable the worktree is.
 */
export async function commitRound(round: PuniAdapterRoundRequest): Promise<string | undefined> {
  const git = async (args: readonly string[]) => {
    const run = await runAwaited(['git', '-C', round.workspace.directory, ...args], {
      env: agentEnvironment(
        round.ambient,
        agentVariables('codex', round.profile),
        round.workspace.environment,
        { GIT_TERMINAL_PROMPT: '0' },
      ),
      timeoutMs: commitTimeoutMs,
    });
    if (run === 'unstarted') return { code: -1, said: 'git could not be started' };
    return { code: run.code, said: `${run.stderr}${run.stdout}`.trim() };
  };
  const status = await git(['status', '--porcelain']);
  if (status.code !== 0) return `git status failed: ${status.said.slice(0, 500)}`;
  if (status.said === '') return undefined;
  const added = await git(['add', '--all']);
  if (added.code !== 0) return `git add failed: ${added.said.slice(0, 500)}`;
  const message = `${round.task}: what codex changed (${round.profile.model.model})`;
  const committed = await git(['commit', '--quiet', '-m', message]);
  if (committed.code !== 0)
    return committed.said.slice(0, 1000) || `git commit exited ${String(committed.code)}`;
  return undefined;
}
