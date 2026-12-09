import { corj } from '@puni-monorepo/shared-failures';
import type { PuniAdapterRoundRequest } from '@puni-monorepo/shared-ports';
import { agentEnvironment, agentVariableNames } from './agent-processes.repository';
import { runAwaited } from './bun-process-runner.repository';

const commitTimeoutMs = 30 * 60 * 1000;

export function isCommittedByPuni(round: PuniAdapterRoundRequest): boolean {
  return round.workspace.kind === 'worktree' && round.profile.permissions.tools.edit === 'allowed';
}

export const commitNote =
  "Your sandbox cannot write git's data, so do not commit: leave your changes in the working tree, and puni commits them on this branch when your turn ends. Pushing and opening pull requests are not possible from your sandbox.";

/** Codex cannot commit: its sandbox keeps the worktree's git directory read-only. */
export async function commitRound(round: PuniAdapterRoundRequest): Promise<string | undefined> {
  const git = async (args: readonly string[]) => {
    const run = await runAwaited(['git', '-C', round.workspace.directory, ...args], {
      env: agentEnvironment(round.ambient, {
        agentOwn: agentVariableNames('codex', round.profile),
        workspace: round.workspace.environment,
        added: { GIT_TERMINAL_PROMPT: '0' },
      }),
      timeoutMs: commitTimeoutMs,
    });
    if (run === 'unstarted') return { code: -1, said: 'git could not be started' };
    return { code: run.code, said: corj.scrubText(`${run.stderr}${run.stdout}`.trim()) };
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
