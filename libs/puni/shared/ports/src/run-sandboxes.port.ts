export type PuniSandboxKind = 'worktree' | 'workspace';

export interface PuniProcessWorkspace {
  readonly directory: string;
  readonly environment: Readonly<Record<string, string>>;
}

export interface PuniRunSandbox extends PuniProcessWorkspace {
  readonly kind: PuniSandboxKind;
  readonly baseCommit?: string | undefined;
  readonly branch?: string | undefined;
  readonly openedFrom?: string | undefined;
  readonly askedFrom?: string | undefined;
}

export type PuniRemoteTips = Readonly<
  Record<
    string,
    {
      readonly url: string;
      readonly tips?: Readonly<Record<string, string>> | undefined;
    }
  >
>;

export interface PuniPushedRef {
  readonly remote: string;
  readonly ref: string;
  readonly from?: string | undefined;
  readonly to: string;
}

export interface PuniOpenedPullRequest {
  readonly url: string;
  readonly head: string;
}

export interface PuniRunSandboxes {
  open(request: {
    readonly runId: string;
    readonly root: string;
    readonly kind: PuniSandboxKind;
    readonly startCommit?: string | undefined;
    readonly opened?: Pick<PuniRunSandbox, 'directory' | 'openedFrom'> | undefined;
  }): Promise<PuniRunSandbox>;
  /** With `keepWork`, the branch stays while it holds a commit no other ref holds, so work is not lost. */
  close(request: {
    readonly runId: string;
    readonly root: string;
    readonly keepWork?: boolean | undefined;
  }): Promise<void>;
  headOf(root: string): Promise<string | undefined>;
  remoteTips(directory: string): Promise<PuniRemoteTips>;
  /** Only refs moved to commits `HEAD` holds: worktrees of one repository share remotes. */
  pushesSince(directory: string, before: PuniRemoteTips): Promise<readonly PuniPushedRef[]>;
  pullRequestsFor(
    directory: string,
    pushes: readonly PuniPushedRef[],
    since: string,
  ): Promise<readonly PuniOpenedPullRequest[] | undefined>;
}
