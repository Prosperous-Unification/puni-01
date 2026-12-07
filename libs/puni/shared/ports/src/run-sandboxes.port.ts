/** How a run's tasks are kept apart from the workspace it started in. */
export type PuniSandboxKind = 'worktree' | 'workspace';

/** Where processes run: a directory, and what every process started there runs with beside its own. */
export interface PuniProcessWorkspace {
  readonly directory: string;
  readonly environment: Readonly<Record<string, string>>;
}

/**
 * The directory a run's tasks work in, once opened: `worktree`, a git worktree of the workspace
 * on a branch of the run's own, from the commit the workspace was at; or `workspace`, the
 * workspace itself. `environment` is what every process a round starts there runs with beside its
 * own: the hooks that guard pushes. `openedFrom` is the checkout a worktree was first opened from;
 * `askedFrom` is the checkout that asked for the sandbox, where it is neither that one nor the
 * sandbox itself.
 */
export interface PuniRunSandbox extends PuniProcessWorkspace {
  readonly kind: PuniSandboxKind;
  readonly baseCommit?: string | undefined;
  readonly branch?: string | undefined;
  readonly openedFrom?: string | undefined;
  readonly askedFrom?: string | undefined;
}

/**
 * Each remote of a repository as read at one time, by name: the URL git pushes to, after any
 * `insteadOf` rewrite, and the tip of each ref as `git ls-remote` reads them, by ref; no `tips`
 * where the remote could not be read.
 */
export type PuniRemoteTips = Readonly<
  Record<
    string,
    {
      readonly url: string;
      readonly tips?: Readonly<Record<string, string>> | undefined;
    }
  >
>;

/** A ref a round moved on a remote: which, from what tip to what. */
export interface PuniPushedRef {
  readonly remote: string;
  readonly ref: string;
  readonly from?: string | undefined;
  readonly to: string;
}

/** A pull request a forge holds for a pushed branch. */
export interface PuniOpenedPullRequest {
  readonly url: string;
  readonly head: string;
}

/**
 * The sandboxes runs work in on this host. Opening one twice answers the same sandbox, whatever
 * checkout asks; `opened` is the sandbox as it was opened before, which it stays. A
 * workspace that is not a git repository cannot have a worktree, which is refused naming it. A
 * worktree that is opened first starts at `startCommit`, which must be there, or without one at the
 * commit the workspace is at.
 */
export interface PuniRunSandboxes {
  open(request: {
    readonly runId: string;
    readonly root: string;
    readonly kind: PuniSandboxKind;
    readonly startCommit?: string | undefined;
    readonly opened?: Pick<PuniRunSandbox, 'directory' | 'openedFrom'> | undefined;
  }): Promise<PuniRunSandbox>;
  /**
   * Removes the worktree of run `runId` and its branch from the repository at `root`, with the
   * commits only that branch holds: for a run or an attempt that is over. With `keepWork`, for a
   * run that ended done, the branch stays while it holds a commit no other ref holds, so work
   * nobody pushed or merged is not lost. A run that has neither is left as it is.
   *
   * @throws Error naming the worktree or the branch when git cannot remove it.
   */
  close(request: {
    readonly runId: string;
    readonly root: string;
    readonly keepWork?: boolean | undefined;
  }): Promise<void>;
  /** The full hash of the commit the checkout at `root` is at; none where git has none there. */
  headOf(root: string): Promise<string | undefined>;
  /** The tips of every remote of the repository at `directory`, read from the remotes. */
  remoteTips(directory: string): Promise<PuniRemoteTips>;
  /**
   * The refs that moved since `before` to a commit the `HEAD` of `directory` holds, or held since
   * it was made, and no tip of that remote in `before` does: the pushes of its work, and not those
   * of work made elsewhere, which worktrees of one repository share, nor a tag or branch someone
   * else put on a commit that was already there. A ref deleted since whose tip `HEAD` held counts
   * as pushed, to the all-zero id. A remote `before` does not have or could not read was added
   * since, or could not be read, so each of its refs that `HEAD` holds counts as pushed. Where
   * what was pushed cannot be seen, the remote counts as pushed to, with no tip and a `ref` that
   * says why: its push URL changed, it was removed, or it cannot be read now.
   */
  pushesSince(directory: string, before: PuniRemoteTips): Promise<readonly PuniPushedRef[]>;
  /**
   * The pull requests the forge holds for `pushes` that were opened at `since` (ISO 8601) or after,
   * or `undefined` when no forge can be asked from this host.
   */
  pullRequestsFor(
    directory: string,
    pushes: readonly PuniPushedRef[],
    since: string,
  ): Promise<readonly PuniOpenedPullRequest[] | undefined>;
}
