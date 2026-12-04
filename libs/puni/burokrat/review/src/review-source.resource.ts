import { describeCause } from '@puni-monorepo/shared-failures';
import type { Git, WorkingTreeDigest } from '@puni-monorepo/shared-ports';
import type { ReviewSource } from './contract';
import { ReviewInputFailed } from './failures';

/** Pins the full commit and fingerprints explicit working tree reviews. */
export function createReviewSource({
  git,
  workingTreeDigest,
}: {
  readonly git: Git;
  readonly workingTreeDigest: WorkingTreeDigest;
}): ReviewSource {
  function snapshotOf(root: string, commit: string): string {
    try {
      return workingTreeDigest.read(root, commit);
    } catch (cause) {
      throw new ReviewInputFailed({
        details: {
          reason: `cannot fingerprint the working tree in ${root}: ${describeCause(cause)}`,
        },
        cause,
      });
    }
  }

  function head(root: string): string {
    const read = git.readFullHead(root);
    if ('failure' in read)
      throw new ReviewInputFailed({
        details: { reason: `cannot read HEAD in ${root}: ${read.failure}` },
      });
    return read.text;
  }

  return {
    capture(root, workingTree) {
      const commit = head(root);
      return workingTree ? { commit, snapshot: snapshotOf(root, commit) } : { commit };
    },
    verify({ snapshot, root, commit }) {
      if (snapshot === undefined) return;
      if (head(root) !== commit || snapshotOf(root, commit) !== snapshot) {
        throw new ReviewInputFailed({
          details: {
            reason:
              'the working tree changed since the review started; start a new review of the current snapshot',
          },
        });
      }
    },
  };
}
