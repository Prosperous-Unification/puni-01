/** How a run's tasks are kept apart from the workspace it started in. */
export type SandboxKind = 'worktree' | 'workspace';

/**
 * The directory a run's tasks work in, once opened: `worktree`, a git worktree of the workspace
 * on a branch of the run's own, from the commit the workspace was at; or `workspace`, the
 * workspace itself. `environment` is what every process a round starts there runs with beside its
 * own: the hooks that guard pushes.
 */
export interface RunSandbox {
  readonly kind: SandboxKind;
  readonly directory: string;
  readonly baseCommit?: string | undefined;
  readonly branch?: string | undefined;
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
 * The sandboxes runs work in on this host. Opening one twice answers the same sandbox. A
 * workspace that is not a git repository cannot have a worktree, which is refused naming it.
 */
export interface RunSandboxes {
  open(request: {
    readonly runId: string;
    readonly root: string;
    readonly kind: SandboxKind;
  }): Promise<RunSandbox>;
  /** The tips of every remote of the repository at `directory`, read from the remotes. */
  remoteTips(directory: string): Promise<RemoteTips>;
  /**
   * The refs that moved since `before` to a commit the `HEAD` of `directory` holds: the pushes of
   * its work, and not those of work made elsewhere, which worktrees of one repository share.
   */
  pushesSince(directory: string, before: RemoteTips): Promise<readonly PushedRef[]>;
  /**
   * The pull requests the forge holds for `pushes`, or `undefined` when no forge can be asked
   * from this host.
   */
  pullRequestsFor(
    directory: string,
    pushes: readonly PushedRef[],
  ): Promise<readonly OpenedPullRequest[] | undefined>;
}
