import type { PuniOrFailure } from '@puni-monorepo/shared-failures';

export type PuniGitListing = PuniOrFailure<{ readonly files: readonly string[] }>;

export type PuniGitIndexEntry =
  | { readonly path: string; readonly kind: 'file' }
  | { readonly path: string; readonly kind: 'symlink'; readonly target: string }
  | { readonly path: string; readonly kind: 'gitlink' };

export type PuniGitIndexEntriesResult = PuniOrFailure<{
  readonly entries: readonly PuniGitIndexEntry[];
}>;

export type PuniGitText = PuniOrFailure<{ readonly text: string }>;

export interface PuniGitWorktree {
  readonly path: string;
  readonly branch?: string | undefined;
}

export type PuniGitWorktreesResult = PuniOrFailure<{
  readonly worktrees: readonly PuniGitWorktree[];
}>;

export type PuniGitBranches = PuniOrFailure<{ readonly branches: readonly string[] }>;

export interface PuniGitMerge {
  readonly hash: string;
  readonly committedAt: Date;
  readonly subject: string;
}

export type PuniGitMergesResult = PuniOrFailure<{ readonly merges: readonly PuniGitMerge[] }>;

/** One entry in Git history: a merge, a squash merge or a direct commit alike. */
interface PuniGitHistoryCommit {
  readonly hash: string;
  /** Full hashes, the first parent first; none for a root commit. */
  readonly parents: readonly string[];
  readonly committedAt: Date;
  /** Its whole message, subject and body, as `git log` prints `%B`. */
  readonly message: string;
}

type PuniGitHistoryCommitsResult = PuniOrFailure<{
  readonly commits: readonly PuniGitHistoryCommit[];
}>;

type PuniGitAncestry = 'all' | 'first-parent';

export interface PuniGitAddedLine {
  readonly path: string;
  readonly line: number;
  readonly text: string;
}

export interface PuniGitCommit {
  readonly fullHash: string;
  /** For display only, since a ref may share its name. */
  readonly shortHash: string;
  readonly message: string;
  readonly addedLines: readonly PuniGitAddedLine[];
}

export type PuniGitCommitsResult = PuniOrFailure<
  { readonly commits: readonly PuniGitCommit[] } | { readonly unknown: string }
>;

export type PuniGitCommitPaths = PuniOrFailure<{
  readonly parents: readonly string[];
  readonly paths: readonly string[];
}>;

export type PuniGitChangeResult = PuniOrFailure<{ readonly changed: true }>;

type PuniGitCommittedText = PuniGitText | { readonly absent: true } | { readonly irregular: true };

export type PuniGitRemoteTip = PuniOrFailure<{ readonly branch: string; readonly commit: string }>;

/** Each entry is the hex SHA-256 of a URL less its user and password (an SSH user stays), so none is told. */
type PuniGitRemoteDestinations = PuniOrFailure<{
  readonly fetch: readonly string[];
  readonly push: readonly string[];
}>;

export type PuniGitNewCommit = PuniOrFailure<{ readonly commit: string }>;

/**
 * The workflow run a records commit publishes for: its message ends with a `Puni-Run: <run>`
 * trailer, as `withRunTrailer` writes it.
 */
export interface PuniRunPublication {
  readonly run: string;
}

type PuniGitPushResult = PuniOrFailure<{ readonly pushed: true } | { readonly moved: true }>;

type PuniGitUrls = PuniOrFailure<{ readonly urls: readonly string[] }>;

type PuniGitBlobResult = PuniOrFailure<{ readonly blob: string } | { readonly absent: true }>;

/** `force` removes or deletes what holds work not merged or committed elsewhere. */
interface PuniGitForce {
  readonly force?: boolean;
}

export interface PuniGit {
  /** An index holding unmerged entries is a `failure`, never an empty or doubled list. */
  listVisibleFiles(root: string): PuniGitListing;
  listIndexEntries(root: string): PuniGitIndexEntriesResult;
  listStagedFiles(root: string): PuniGitListing;
  readStagedText(root: string, path: string): PuniGitText;
  readHeadCommit(root: string): PuniGitText;
  readFullHead(root: string): PuniGitText;
  listCommittedFiles(root: string, commit: string): PuniGitListing;
  findCommittedBlob(root: string, commit: string, path: string): PuniGitBlobResult;
  readRemoteUrls(root: string, remote: string): PuniGitUrls;
  listWorktrees(root: string): PuniGitWorktreesResult;
  /** `prefix` matches up to a slash: `resources` holds `resources/a`, not `resourcesa`. */
  listBranches(root: string, prefix: string, filter: 'all' | 'unmerged'): PuniGitBranches;
  listChangedFiles(root: string): PuniGitListing;
  listMerges(root: string, revisions: string, ancestry: PuniGitAncestry): PuniGitMergesResult;
  /**
   * Whether the checkout's history is cut, as a `--depth` clone or fetch leaves it: a walk over it
   * stops at the cut, so it may miss commits and treat a commit's ancestors as absent.
   */
  isShallowRepository(root: string): PuniOrFailure<{ readonly isShallow: boolean }>;
  /**
   * Whether the checkout's Git configuration marks a promisor remote, as a `--filter` clone does: by
   * `extensions.partialClone` set, a `remote.<name>.promisor` that is true, or a
   * `remote.<name>.partialclonefilter` present alone. Git fetches a missing object from such a
   * remote when a read needs it. Answered from the configuration alone: no object is read and no
   * remote contacted.
   */
  isPartialClone(root: string): PuniOrFailure<{ readonly isPartial: boolean }>;
  /**
   * `revisions` newest first: 'first-parent' follows only first parents, 'all' every parent, as
   * `git log` does with and without `--first-parent`.
   */
  listCommitHistory(
    root: string,
    revisions: string,
    ancestry: PuniGitAncestry,
  ): PuniGitHistoryCommitsResult;
  listCommits(root: string, base: string, head: string): PuniGitCommitsResult;
  listCommitPaths(root: string, fullHash: string): PuniGitCommitPaths;
  /** A commit holds itself and its ancestors. An unresolvable revision is a failure. */
  containsCommit(
    root: string,
    tip: string,
    commit: string,
  ): PuniOrFailure<{ readonly holds: boolean }>;
  addWorktree(root: string, path: string, branch: string, from: string): PuniGitChangeResult;
  addDetachedWorktree(root: string, path: string, commit: string): PuniGitChangeResult;
  removeWorktree(root: string, path: string, options?: PuniGitForce): PuniGitChangeResult;
  deleteBranch(root: string, branch: string, options?: PuniGitForce): PuniGitChangeResult;
  readCommittedText(root: string, commit: string, path: string): PuniGitCommittedText;
  /** The runs `commit`'s `Puni-Run` trailers name, read as run-trailer.ts's `readRunTrailers`. */
  listCommitRuns(root: string, commit: string): PuniOrFailure<{ readonly runs: readonly string[] }>;
  fetchDefaultBranch(root: string, remote: string): PuniGitRemoteTip;
  readRemoteDestinations(root: string, remote: string): PuniGitRemoteDestinations;
  listAltered(root: string, paths: readonly string[]): PuniGitListing;
  /**
   * Hooks run; a commit a hook or filter makes differ from the files is a failure, `HEAD` left at it.
   * A run's `publication` is named in the message's trailer.
   */
  commitPaths(
    root: string,
    paths: readonly string[],
    message: string,
    publication?: PuniRunPublication,
  ): PuniGitNewCommit;
  /** Only in place of exactly `base`; pushes no other ref, never asks for a credential, runs hooks. */
  pushCommit(
    root: string,
    push: {
      readonly remote: string;
      readonly branch: string;
      readonly base: string;
      readonly commit: string;
    },
  ): PuniGitPushResult;
  fastForward(root: string, branch: string, commit: string): PuniGitChangeResult;
}
