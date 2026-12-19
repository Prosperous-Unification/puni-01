import type { PuniOrFailure } from '@puni-monorepo/shared-failures';
import { posix } from 'node:path';
import { recordDirectories, type PuniRecordsRepository } from '@puni-monorepo/shared-records';
import type { PuniFileSystem, PuniGit } from '@puni-monorepo/shared-ports';
import type { PuniCandidateGitResource } from './contract';
import { PuniCandidateGitFailed } from './failures';

export const privateWorktrees = '.git/puni/candidates';

function orThrow<Value extends object>(outcome: PuniOrFailure<Value>, doing: string): Value {
  if ('failure' in outcome) {
    throw new PuniCandidateGitFailed({ details: { doing, reason: outcome.failure } });
  }
  return outcome;
}

export interface PuniCandidateGitRequirements {
  readonly git: PuniGit;
  readonly fileSystem: PuniFileSystem;
}

export function createCandidateGit({
  git,
  fileSystem,
}: PuniCandidateGitRequirements): PuniCandidateGitResource {
  const close = ({ root }: Pick<PuniRecordsRepository, 'root'>, run: string): string => {
    const { worktrees } = orThrow(git.listWorktrees(root), `list the worktrees of ${root}`);
    const path = posix.join(worktrees[0]?.path ?? root, privateWorktrees, run);
    if (worktrees.some((worktree) => worktree.path === path)) {
      orThrow(git.removeWorktree(root, path, { force: true }), `remove the worktree ${path}`);
    }
    return path;
  };
  const requireAsCommitted = (path: string, paths: readonly string[]): void => {
    const doing = `read in ${path} what its commit holds`;
    const { files } = orThrow(git.listAltered(path, paths), doing);
    if (files.length === 0) return;
    const reason = `git changes ${files.join(', ')} between the commit and the worktree; have no attribute or configuration convert its line endings or filter it`;
    throw new PuniCandidateGitFailed({ details: { doing, reason } });
  };
  const holds = (root: string, tip: string, commit: string): boolean =>
    orThrow(
      git.containsCommit(root, tip, commit),
      `check whether ${tip} in ${root} holds ${commit}`,
    ).holds;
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
    commit(worktree, paths, message, publication) {
      const made = git.commitPaths(worktree, paths, message, publication);
      const { commit } = orThrow(made, `commit ${paths.join(', ')}`);
      requireAsCommitted(worktree, paths);
      return commit;
    },
    writeFile(worktree, path, text) {
      const segments = path.split('/');
      for (const [index, segment] of segments.entries()) {
        const place = posix.join(worktree, ...segments.slice(0, index + 1));
        const kind = fileSystem.stat(place, 'no-follow');
        const wanted = index === segments.length - 1 ? 'file' : 'directory';
        if (kind === 'absent' && wanted === 'directory') {
          fileSystem.makeDirectory(place);
        } else if (kind !== 'absent' && kind !== wanted) {
          const reason = `${segment} is a ${kind} there, not a ${wanted}`;
          throw new PuniCandidateGitFailed({ details: { doing: `write ${path}`, reason } });
        }
      }
      fileSystem.write(posix.join(worktree, path), text);
    },
    isNextAfter({ root }, base, commit) {
      const { parents } = orThrow(
        git.listCommitPaths(root, commit),
        `read the parents of ${commit} in ${root}`,
      );
      const continuesBase =
        parents.includes(base) || (holds(root, commit, base) && !holds(root, base, commit));
      return (
        continuesBase && parents.every((parent) => parent === base || holds(root, base, parent))
      );
    },
    holds: ({ root }, tip, commit) => holds(root, tip, commit),
    push({ root, remote, branch }, base, commit) {
      const pushed = git.pushCommit(root, { remote, branch, base, commit });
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
