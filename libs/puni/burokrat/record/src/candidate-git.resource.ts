import type { PuniOrFailure } from '@puni-monorepo/shared-failures';
import { posix } from 'node:path';
import { recordDirectories, type PuniRecordsRepository } from '@puni-monorepo/shared-records';
import type { PuniGit } from '@puni-monorepo/shared-ports';
import type { PuniCandidateGitResource } from './contract';
import { PuniCandidateGitFailed } from './failures';

/** The directory, in the main checkout, that holds the private worktrees. */
export const privateWorktrees = '.git/puni/candidates';

/** The value of a git outcome; a failure is thrown, saying what git was `doing`. */
function orThrow<Value extends object>(outcome: PuniOrFailure<Value>, doing: string): Value {
  if ('failure' in outcome) {
    throw new PuniCandidateGitFailed({ details: { doing, reason: outcome.failure } });
  }
  return outcome;
}

/** What {@link createCandidateGit} needs from its host. */
export interface PuniCandidateGitRequirements {
  readonly git: PuniGit;
}

/** The {@link PuniCandidateGitResource} over `git`. */
export function createCandidateGit({
  git,
}: PuniCandidateGitRequirements): PuniCandidateGitResource {
  /** Removes the private worktree of `run`, if it has one, and answers the path it has or would have. */
  const close = ({ root }: Pick<PuniRecordsRepository, 'root'>, run: string): string => {
    const { worktrees } = orThrow(git.listWorktrees(root), `list the worktrees of ${root}`);
    const path = posix.join(worktrees[0]?.path ?? root, privateWorktrees, run);
    if (worktrees.some((worktree) => worktree.path === path)) {
      orThrow(git.removeWorktree(root, path, true), `remove the worktree ${path}`);
    }
    return path;
  };
  /** Fails for a file at or below `paths` of the worktree `path` that is not as its commit holds it. */
  const requireAsCommitted = (path: string, paths: readonly string[]): void => {
    const doing = `read in ${path} what its commit holds`;
    const { files } = orThrow(git.listAltered(path, paths), doing);
    if (files.length === 0) return;
    const reason = `git changes ${files.join(', ')} between the commit and the worktree; have no attribute or configuration convert its line endings or filter it`;
    throw new PuniCandidateGitFailed({ details: { doing, reason } });
  };
  /** How many commits `to` reaches and `from` does not. */
  const countCommits = (root: string, from: string, to: string): number => {
    const listed = git.listCommits(root, from, to);
    const doing = `list the commits from ${from} to ${to}`;
    if ('unknown' in listed) {
      const reason = `${listed.unknown} is no commit there`;
      throw new PuniCandidateGitFailed({ details: { doing, reason } });
    }
    return orThrow(listed, doing).commits.length;
  };
  return {
    requireDestination({ root, remote, destination }) {
      const doing = `find where ${remote} of ${root} goes`;
      const { fetch, push } = orThrow(git.readRemoteDestinations(root, remote), doing);
      const fail = (reason: string): never => {
        throw new PuniCandidateGitFailed({ details: { doing, reason } });
      };
      if (fetch.length !== 1 || push.length !== 1) {
        const counts = `${String(fetch.length)} and pushed to ${String(push.length)}`;
        return fail(`it is fetched from ${counts} places, and must be from and to one`);
      }
      if (fetch[0] !== push[0]) fail('it is pushed to another place than it is fetched from');
      if (push[0] !== destination) fail('it is another place than the run started with');
    },
    fetchTip({ root, remote, branch }) {
      const doing = `fetch the default branch of ${remote} in ${root}`;
      const tip = orThrow(git.fetchDefaultBranch(root, remote), doing);
      if (tip.branch !== branch) {
        const reason = `it is now ${tip.branch}, and the run started with ${branch}`;
        throw new PuniCandidateGitFailed({ details: { doing, reason } });
      }
      return tip.commit;
    },
    open(repository, run, commit) {
      const path = close(repository, run);
      const added = git.addDetachedWorktree(repository.root, path, commit);
      orThrow(added, `add the worktree ${path}`);
      requireAsCommitted(path, Object.values(recordDirectories));
      return path;
    },
    commit(worktree, paths, message) {
      const made = git.commitPaths(worktree, paths, message);
      const { commit } = orThrow(made, `commit ${paths.join(', ')}`);
      requireAsCommitted(worktree, paths);
      return commit;
    },
    isNextAfter({ root }, base, commit) {
      return countCommits(root, base, commit) === 1 && countCommits(root, commit, base) === 0;
    },
    holds: ({ root }, tip, commit) => countCommits(root, tip, commit) === 0,
    push({ root, remote, branch }, base, commit) {
      const pushed = git.pushCommit(root, remote, branch, base, commit);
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
        throw new PuniCandidateGitFailed({ details: { doing, reason } });
      }
      orThrow(git.fastForward(root, branch, commit), doing);
    },
  };
}
