import type { CheckoutFilesResource } from '@puni-monorepo/shared-checkout';
import type { Git } from '@puni-monorepo/shared-ports';
import type { RemoteRecords } from '@puni-monorepo/shared-records';
import { defectCall } from '@puni-monorepo/shared-service';
import type { CandidateGit } from './contract';
import { CandidateGitFailed } from './failures';

/** The remote records are read from. */
const remote = 'origin';

/** The {@link RemoteRecords}, read in a private worktree that is gone afterwards. */
export function createRemoteRecords({
  git,
  checkoutFiles,
  candidateGit,
}: {
  readonly git: Git;
  readonly checkoutFiles: CheckoutFilesResource;
  readonly candidateGit: CandidateGit;
}): RemoteRecords {
  return {
    read(root, work) {
      const tip = git.fetchDefaultBranch(root, remote);
      if ('failure' in tip) {
        const doing = `fetch the default branch of ${remote} in ${root}`;
        return defectCall(`cannot ${doing}: ${tip.failure}`);
      }
      const reader = `read-${crypto.randomUUID()}`;
      try {
        const worktree = candidateGit.open({ root }, reader, tip.commit);
        try {
          return work(checkoutFiles.open(worktree, 'system-records'));
        } finally {
          candidateGit.close({ root }, reader);
        }
      } catch (caught) {
        if (caught instanceof CandidateGitFailed) return defectCall(caught.message, caught);
        throw caught;
      }
    },
  };
}
