import { posix } from 'node:path';
import type { PuniCheckoutFilesResource } from '@puni-monorepo/shared-checkout';
import type { PuniClock, PuniGit } from '@puni-monorepo/shared-ports';
import type { PuniRemoteRecords } from '@puni-monorepo/shared-records';
import { defectCall } from '@puni-monorepo/shared-service';
import { privateWorktrees } from './candidate-git.resource';
import type { PuniCandidateGitResource } from './contract';
import { PuniCandidateGitFailed } from './failures';

/** The remote records are read from. */
const remote = 'origin';

/**
 * How old a reader's worktree is, in milliseconds, before a read takes it for one a killed process
 * left: an hour, far longer than any read takes.
 */
const staleReaderMs = 60 * 60 * 1000;

/**
 * The private worktrees of readers in the repository at `root` that are stale at `now`: named
 * `read-<ms>-<uuid>` and older than {@link staleReaderMs}, or named `read-<uuid>`, as puni named
 * them before it put the time in the name.
 */
function staleReaders(git: PuniGit, root: string, now: number): string[] {
  const listed = git.listWorktrees(root);
  if ('failure' in listed)
    return defectCall(`cannot list the worktrees of ${root}: ${listed.failure}`);
  const main = listed.worktrees[0]?.path ?? root;
  const home = posix.join(main, privateWorktrees);
  return listed.worktrees.flatMap(({ path }) => {
    const name = posix.basename(path);
    if (posix.dirname(path) !== home || !name.startsWith('read-')) return [];
    const started = /^read-(\d+)-/u.exec(name)?.[1];
    return started === undefined || now - Number(started) > staleReaderMs ? [name] : [];
  });
}

/**
 * The {@link PuniRemoteRecords}, read in a private worktree that is gone afterwards. Each read first
 * removes the stale worktrees of readers a killed process left (see {@link staleReaders}).
 */
export function createRemoteRecords({
  git,
  clock,
  checkoutFiles,
  candidateGit,
}: {
  readonly git: PuniGit;
  readonly clock: PuniClock;
  readonly checkoutFiles: PuniCheckoutFilesResource;
  readonly candidateGit: PuniCandidateGitResource;
}): PuniRemoteRecords {
  return {
    read(root, work) {
      const tip = git.fetchDefaultBranch(root, remote);
      if ('failure' in tip) {
        const doing = `fetch the default branch of ${remote} in ${root}`;
        return defectCall(`cannot ${doing}: ${tip.failure}`);
      }
      const now = clock.now().getTime();
      const reader = `read-${String(now)}-${crypto.randomUUID()}`;
      try {
        for (const stale of staleReaders(git, root, now)) candidateGit.close({ root }, stale);
        try {
          const worktree = candidateGit.open({ root }, reader, tip.commit);
          return work(checkoutFiles.open(worktree, 'system-records'));
        } finally {
          candidateGit.close({ root }, reader);
        }
      } catch (caught) {
        if (caught instanceof PuniCandidateGitFailed) return defectCall(caught.message, caught);
        throw caught;
      }
    },
  };
}
