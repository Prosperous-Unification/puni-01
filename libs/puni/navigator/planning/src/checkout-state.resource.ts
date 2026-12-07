import { describeCause } from '@puni-monorepo/shared-failures';
import type { PuniGit, PuniWorkingTreeDigest } from '@puni-monorepo/shared-ports';
import type { PuniCheckoutStateResource } from './contract';
import { PuniCheckoutStateUnreadable } from './failures';

/** What {@link createCheckoutState} needs from its host. */
export interface PuniCheckoutStateRequirements {
  readonly git: PuniGit;
  readonly workingTreeDigest: PuniWorkingTreeDigest;
}

function fail(doing: string, reason: string, cause?: unknown): never {
  throw new PuniCheckoutStateUnreadable({ details: { doing, reason }, cause });
}

/**
 * The {@link PuniCheckoutStateResource} over the host's git, so every run of git acts on the repository it is
 * asked about, whatever a hook's variables point at.
 */
export function createCheckoutState({
  git,
  workingTreeDigest,
}: PuniCheckoutStateRequirements): PuniCheckoutStateResource {
  const headOf = (root: string): string => {
    const head = git.readFullHead(root);
    return 'failure' in head ? fail(`read HEAD in ${root}`, head.failure) : head.text;
  };
  return {
    read(root) {
      const head = headOf(root);
      try {
        return { head, tree: workingTreeDigest.read(root, head) };
      } catch (cause) {
        return fail(`fingerprint the working tree in ${root}`, describeCause(cause), cause);
      }
    },
    filesOf(root, commit) {
      const listed = git.listCommittedFiles(root, commit);
      if ('failure' in listed) return fail(`list the files of ${commit}`, listed.failure);
      return new Set(listed.files);
    },
    mainCheckout(root) {
      const listed = git.listWorktrees(root);
      if ('failure' in listed) return fail(`list the worktrees of ${root}`, listed.failure);
      return listed.worktrees[0]?.path ?? fail(`list the worktrees of ${root}`, 'there are none');
    },
    destination(root, remote) {
      const doing = `find where ${remote} of ${root} goes`;
      const found = git.readRemoteDestinations(root, remote);
      if ('failure' in found) return fail(doing, found.failure);
      const [fetched, ...moreFetched] = found.fetch;
      const [pushed, ...morePushed] = found.push;
      if (
        pushed === undefined ||
        moreFetched.length + morePushed.length > 0 ||
        fetched !== pushed
      ) {
        return fail(doing, 'it is not fetched from and pushed to one and the same place');
      }
      return pushed;
    },
    configuredUrls(root, remote) {
      const read = git.readRemoteUrls(root, remote);
      if ('failure' in read)
        return fail(`read how ${remote} of ${root} is configured`, read.failure);
      return read.urls;
    },
    blobAt(root, commit, path) {
      const found = git.findCommittedBlob(root, commit, path);
      if ('failure' in found) return fail(`find ${path} in ${commit}`, found.failure);
      return 'blob' in found ? found.blob : undefined;
    },
    defaultTip(root, remote) {
      const tip = git.fetchDefaultBranch(root, remote);
      const doing = `fetch the default branch of ${remote} in ${root}`;
      return 'failure' in tip ? fail(doing, tip.failure) : tip;
    },
  };
}
