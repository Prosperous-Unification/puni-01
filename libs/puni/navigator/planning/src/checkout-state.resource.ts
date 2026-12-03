import { describeCause } from '@puni-monorepo/shared-failures';
import type { Git, ProcessRunner, WorkingTreeDigest } from '@puni-monorepo/shared-ports';
import type { CheckoutState } from './contract';
import { CheckoutStateUnreadable } from './failures';

/** What {@link createCheckoutState} needs from its host. */
export interface CheckoutStateRequirements {
  readonly git: Git;
  readonly processRunner: ProcessRunner;
  readonly workingTreeDigest: WorkingTreeDigest;
}

function fail(doing: string, reason: string, cause?: unknown): never {
  throw new CheckoutStateUnreadable({ details: { doing, reason }, cause });
}

/** The {@link CheckoutState} over the host's git. */
export function createCheckoutState({
  git,
  processRunner,
  workingTreeDigest,
}: CheckoutStateRequirements): CheckoutState {
  const headOf = (root: string): string => {
    const doing = `read HEAD in ${root}`;
    const ran = processRunner.run(['git', 'rev-parse', '--verify', 'HEAD'], { cwd: root });
    if (ran.kind === 'unstarted') return fail(doing, ran.reason);
    const head = ran.stdout.trim();
    return ran.exitCode === 0 && /^[0-9a-f]{40,64}$/u.test(head)
      ? head
      : fail(doing, ran.stderr.trim() || 'expected the full hash of a commit');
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
      const doing = `list the files of ${commit}`;
      const argv = ['git', 'ls-tree', '-r', '-z', '--full-tree', commit];
      const ran = processRunner.run(argv, { cwd: root });
      if (ran.kind === 'unstarted') return fail(doing, ran.reason);
      if (ran.exitCode !== 0) return fail(doing, ran.stderr.trim());
      const entries = ran.stdout.split('\0').filter((entry) => entry.startsWith('100'));
      return new Set(entries.map((entry) => entry.slice(entry.indexOf('\t') + 1)));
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
      const doing = `read how ${remote} of ${root} is configured`;
      const argv = ['git', 'config', '--get-all', '-z', `remote.${remote}.url`];
      const ran = processRunner.run(argv, { cwd: root });
      if (ran.kind === 'unstarted') return fail(doing, ran.reason);
      if (ran.exitCode !== 0) return fail(doing, ran.stderr.trim() || 'it has no URL');
      return ran.stdout.split('\0').filter((url) => url !== '');
    },
    isOnDefaultBranch(root, remote, commit) {
      const tip = git.fetchDefaultBranch(root, remote);
      const doing = `fetch the default branch of ${remote} in ${root}`;
      if ('failure' in tip) return fail(doing, tip.failure);
      const argv = ['git', 'merge-base', '--is-ancestor', commit, tip.commit];
      const ran = processRunner.run(argv, { cwd: root });
      const asking = `find ${commit} in ${tip.branch} of ${remote}`;
      if (ran.kind === 'unstarted') return fail(asking, ran.reason);
      if (ran.exitCode !== 0 && ran.exitCode !== 1) return fail(asking, ran.stderr.trim());
      return ran.exitCode === 0;
    },
    defaultBranch(root, remote) {
      const tip = git.fetchDefaultBranch(root, remote);
      const doing = `fetch the default branch of ${remote} in ${root}`;
      return 'failure' in tip ? fail(doing, tip.failure) : tip.branch;
    },
  };
}
