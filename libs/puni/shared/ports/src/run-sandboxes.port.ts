/** How a run's tasks are kept apart from the workspace it started in. */
export type SandboxKind = 'worktree' | 'workspace';

/**
 * The directory a run's tasks work in, once opened: `worktree`, a git worktree of the workspace
 * on a branch of the run's own, from the commit the workspace was at; or `workspace`, the
 * workspace itself. `environment` is what every process a round starts there runs with beside its
 * own: the hooks that guard pushes. `openedFrom` is the checkout a worktree was first opened from;
 * `askedFrom` is the checkout that asked for the sandbox, where it is neither that one nor the
 * sandbox itself.
 */
export interface RunSandbox {
  readonly kind: SandboxKind;
  readonly directory: string;
  readonly baseCommit?: string | undefined;
  readonly branch?: string | undefined;
  readonly openedFrom?: string | undefined;
  readonly askedFrom?: string | undefined;
  readonly environment: Readonly<Record<string, string>>;
}

/** The tip of each ref of each remote, as `git ls-remote` reads them, by remote then ref. */
export type RemoteTips = Readonly<Record<string, Readonly<Record<string, string>>>>;

/** A ref a round moved on a remote: which, from what tip to what. */
export interface PushedRef {
  readonly remote: string;
  readonly ref: string;
  readonly from?: string | undefined;
  readonly to: string;
}

/** A pull request a forge holds for a pushed branch. */
export interface OpenedPullRequest {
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
export interface RunSandboxes {
  open(request: {
    readonly runId: string;
    readonly root: string;
    readonly kind: SandboxKind;
    readonly startCommit?: string | undefined;
    readonly opened?: Pick<RunSandbox, 'directory' | 'openedFrom'> | undefined;
  }): Promise<RunSandbox>;
  /**
   * Removes the worktree of run `runId` and its branch from the repository at `root`, with the
   * commits only that branch holds: for a run or an attempt that is over. A run that has neither
   * is left as it is.
   *
   * @throws Error naming the worktree or the branch when git cannot remove it.
   */
  close(request: { readonly runId: string; readonly root: string }): Promise<void>;
  /** The full hash of the commit the checkout at `root` is at; none where git has none there. */
  headOf(root: string): Promise<string | undefined>;
  /** The tips of every remote of the repository at `directory`, read from the remotes. */
  remoteTips(directory: string): Promise<RemoteTips>;
  /**
   * The refs that moved since `before` to a commit the `HEAD` of `directory` holds and no tip of
   * that remote in `before` does: the pushes of its work, and not those of work made elsewhere,
   * which worktrees of one repository share, nor a tag or branch someone else put on a commit that
   * was already there. A remote `before` does not have was added since, or could not be read, so
   * each of its refs that `HEAD` holds counts as pushed.
   */
  pushesSince(directory: string, before: RemoteTips): Promise<readonly PushedRef[]>;
  /**
   * The pull requests the forge holds for `pushes` that were opened at `since` (ISO 8601) or after,
   * or `undefined` when no forge can be asked from this host.
   */
  pullRequestsFor(
    directory: string,
    pushes: readonly PushedRef[],
    since: string,
  ): Promise<readonly OpenedPullRequest[] | undefined>;
}
