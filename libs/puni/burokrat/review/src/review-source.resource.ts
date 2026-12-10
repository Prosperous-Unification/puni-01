import { describeCause } from '@puni-monorepo/shared-failures';
import type { PuniGit, PuniWorkingTreeDigest } from '@puni-monorepo/shared-ports';
import type { PuniReviewSourceResource } from './contract';
import { PuniReviewInputFailed } from './failures';

export function createReviewSource({
  git,
  workingTreeDigest,
}: {
  readonly git: PuniGit;
  readonly workingTreeDigest: PuniWorkingTreeDigest;
}): PuniReviewSourceResource {
  function snapshotStep<Value>(doing: string, step: () => Value): Value {
    try {
      return step();
    } catch (cause) {
      throw new PuniReviewInputFailed({
        details: { reason: `cannot ${doing}: ${describeCause(cause)}` },
        cause,
      });
    }
  }

  function head(root: string): string {
    const read = git.readFullHead(root);
    if ('failure' in read)
      throw new PuniReviewInputFailed({
        details: { reason: `cannot read HEAD in ${root}: ${read.failure}` },
      });
    return read.text;
  }

  return {
    head,
    capture(root, commit, start) {
      const { digest, snapshotCommit } = snapshotStep(`capture the working tree in ${root}`, () =>
        workingTreeDigest.capture(root, commit, start),
      );
      return { snapshot: digest, snapshotCommit };
    },
    publish(root, ref, snapshotCommit) {
      snapshotStep(`publish the snapshot ref ${ref} in ${root}`, () => {
        workingTreeDigest.publish(root, ref, snapshotCommit);
      });
    },
    verify({ snapshot, root, commit }) {
      if (snapshot === undefined) return;
      const unchanged =
        head(root) === commit &&
        snapshotStep(`fingerprint the working tree in ${root}`, () =>
          workingTreeDigest.read(root, commit),
        ) === snapshot;
      if (!unchanged) {
        throw new PuniReviewInputFailed({
          details: {
            reason:
              'the working tree changed since the review started; start a new review of the current snapshot',
          },
        });
      }
    },
    release(root, ref, snapshotCommit) {
      snapshotStep(`release the snapshot ref ${ref} in ${root}`, () => {
        workingTreeDigest.release(root, ref, snapshotCommit);
      });
    },
  };
}
