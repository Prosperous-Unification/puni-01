import { posix } from 'node:path';
import type { Git } from '@puni-monorepo/shared-ports';
import type { CandidateGit, RecordsRepository } from './contract';
import { CandidateGitFailed } from './failures';

/** The directory, in the main checkout, that holds the private worktrees. */
const privateWorktrees = '.git/puni/candidates';

/** The value of a git outcome; a failure is thrown, saying what git was `doing`. */
function orThrow<Value extends object>(
  outcome: Value | { readonly failure: string },
  doing: string,
): Value {
  if ('failure' in outcome) {
    throw new CandidateGitFailed({ details: { doing, reason: outcome.failure } });
  }
  return outcome;
}

/** What {@link createCandidateGit} needs from its host. */
export interface CandidateGitRequirements {
  readonly git: Git;
}

/** The {@link CandidateGit} over `git`. */
export function createCandidateGit({ git }: CandidateGitRequirements): CandidateGit {
  /** Removes the private worktree of `run`, if it has one, and answers the path it has or would have. */
  const close = ({ root }: RecordsRepository, run: string): string => {
    const { worktrees } = orThrow(git.listWorktrees(root), `list the worktrees of ${root}`);
    const path = posix.join(worktrees[0]?.path ?? root, privateWorktrees, run);
    if (worktrees.some((worktree) => worktree.path === path)) {
      orThrow(git.removeWorktree(root, path, true), `remove the worktree ${path}`);
    }
    return path;
  };
  return {
    fetchTip({ root, remote, branch }) {
      const doing = `fetch the default branch of ${remote} in ${root}`;
      const tip = orThrow(git.fetchDefaultBranch(root, remote), doing);
      if (tip.branch !== branch) {
        const reason = `it is now ${tip.branch}, and the run started with ${branch}`;
        throw new CandidateGitFailed({ details: { doing, reason } });
      }
      return tip.commit;
    },
    open(repository, run, commit) {
      const path = close(repository, run);
      const added = git.addDetachedWorktree(repository.root, path, commit);
      orThrow(added, `add the worktree ${path}`);
      return path;
    },
    commit: (worktree, paths, message) =>
      orThrow(git.commitPaths(worktree, paths, message), `commit ${paths.join(', ')}`).commit,
    isNextAfter({ root }, base, commit) {
      const count = (from: string, to: string): number => {
        const listed = git.listCommits(root, from, to);
        const doing = `list the commits from ${from} to ${to}`;
        if ('unknown' in listed) {
          const reason = `${listed.unknown} is no commit there`;
          throw new CandidateGitFailed({ details: { doing, reason } });
        }
        return orThrow(listed, doing).commits.length;
      };
      return count(base, commit) === 1 && count(commit, base) === 0;
    },
    holds: ({ root, remote, branch }, commit) =>
      orThrow(git.remoteHolds(root, remote, branch, commit), `ask ${remote} for ${commit}`).holds,
    push({ root, remote, branch }, commit) {
      const pushed = git.pushCommit(root, remote, branch, commit);
      return 'moved' in orThrow(pushed, `push ${commit} to ${branch} of ${remote}`)
        ? 'moved'
        : 'pushed';
    },
    close: (repository, run) => {
      close(repository, run);
    },
    forward({ root, branch }, commit) {
      const doing = `fast-forward ${root}`;
      const { files } = orThrow(git.listChangedFiles(root), doing);
      if (files.length > 0) {
        const reason = `it has changes, as in ${files[0] ?? ''}`;
        throw new CandidateGitFailed({ details: { doing, reason } });
      }
      orThrow(git.fastForward(root, branch, commit), doing);
    },
  };
}
