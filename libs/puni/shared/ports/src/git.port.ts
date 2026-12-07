/** Why git gave nothing, or made no change: its error, as the failure names it. */
export interface PuniGitFailure {
  readonly failure: string;
}

/** What a git operation answers when it works, `Payload`, or the {@link PuniGitFailure} it ended in. */
export type PuniGitResult<Payload> = Payload | PuniGitFailure;

/** Paths relative to the repository root, or why git gave none. */
export type PuniGitListing = PuniGitResult<{ readonly files: readonly string[] }>;

/**
 * One entry of a git index, by the kind its mode names: a regular file, executable or not; a
 * symlink, with the target text the index holds for it; or a gitlink, a commit of another
 * repository recorded in place of a directory.
 */
export type PuniGitIndexEntry =
  | { readonly path: string; readonly kind: 'file' }
  | { readonly path: string; readonly kind: 'symlink'; readonly target: string }
  | { readonly path: string; readonly kind: 'gitlink' };

/** The entries of a git index by path, or why git gave none. */
export type PuniGitIndexEntriesResult = PuniGitResult<{
  readonly entries: readonly PuniGitIndexEntry[];
}>;

/** The text of one file as git holds it, or why git gave none. */
export type PuniGitText = PuniGitResult<{ readonly text: string }>;

/** One worktree of a repository: its absolute path as git prints it, and its branch if any. */
export interface PuniGitWorktree {
  readonly path: string;
  /** The branch checked out there, without `refs/heads/`; none when `HEAD` is detached. */
  readonly branch?: string | undefined;
}

/** The worktrees of a repository, the main one first, or why git gave none. */
export type PuniGitWorktreesResult = PuniGitResult<{
  readonly worktrees: readonly PuniGitWorktree[];
}>;

/** Branch names without `refs/heads/`, or why git gave none. */
export type PuniGitBranches = PuniGitResult<{ readonly branches: readonly string[] }>;

/** One merge commit: its full hash, when it was committed, and its subject line. */
export interface PuniGitMerge {
  readonly hash: string;
  readonly committedAt: Date;
  readonly subject: string;
}

/** Merge commits, newest first, or why git gave none. */
export type PuniGitMergesResult = PuniGitResult<{ readonly merges: readonly PuniGitMerge[] }>;

/** Which ancestors of a revision a history walk follows: every parent, or only the first. */
export type PuniGitAncestry = 'all' | 'first-parent';

/** One line a commit adds: the file's path, its line number in that commit, and its text. */
export interface PuniGitAddedLine {
  readonly path: string;
  readonly line: number;
  readonly text: string;
}

/**
 * One commit of a range: its full hash, the short hash git abbreviates it to (for display only,
 * since a ref may share its name), its whole message, and the lines it adds against its first
 * parent, or against nothing for a commit with no parent.
 */
export interface PuniGitCommit {
  readonly fullHash: string;
  readonly shortHash: string;
  readonly message: string;
  readonly addedLines: readonly PuniGitAddedLine[];
}

/**
 * The commits of a range, oldest first; or the revision of it that names no commit; or why git
 * gave none.
 */
export type PuniGitCommitsResult = PuniGitResult<
  { readonly commits: readonly PuniGitCommit[] } | { readonly unknown: string }
>;

/** The paths a commit adds, changes or removes against its first parent, and its parents' full hashes; or why git gave none. */
export type PuniGitCommitPaths = PuniGitResult<{
  readonly parents: readonly string[];
  readonly paths: readonly string[];
}>;

/** A change git made, or why it made none. */
export type PuniGitChangeResult = PuniGitResult<{ readonly changed: true }>;

/**
 * The text of a file in a commit; or `absent` when the commit has no such path; or `irregular` when
 * the path is no regular file there, such as a link; or why git gave none.
 */
export type PuniGitCommittedText =
  PuniGitText | { readonly absent: true } | { readonly irregular: true };

/** A branch of a remote and the full hash of its tip, or why git gave none. */
export type PuniGitRemoteTip = PuniGitResult<{ readonly branch: string; readonly commit: string }>;

/**
 * Where a remote is fetched from and pushed to, one entry for each URL its configuration resolves
 * to; or why git gave none. An entry is the SHA-256, as lower-case hex, of the URL without the user
 * and password it may hold, so that it can be kept and compared without telling either; the user of
 * an SSH URL, which names the place, stays in it.
 */
export type PuniGitRemoteDestinations = PuniGitResult<{
  readonly fetch: readonly string[];
  readonly push: readonly string[];
}>;

/** The full hash of a commit git made, or why it made none. */
export type PuniGitNewCommit = PuniGitResult<{ readonly commit: string }>;

/**
 * A push the remote took; or `moved` when it was refused because the remote branch is at another
 * commit than the one the push was to replace; or why it was refused otherwise.
 */
export type PuniGitPushResult = PuniGitResult<{ readonly pushed: true } | { readonly moved: true }>;

/** The URLs a remote's configuration names, as it names them; or why git gave none. */
export type PuniGitUrls = PuniGitResult<{ readonly urls: readonly string[] }>;

/** The id of the blob a commit holds at a path; `absent` when it holds no regular file there; or why git gave none. */
export type PuniGitBlobResult = PuniGitResult<
  { readonly blob: string } | { readonly absent: true }
>;

/** Raw access to git. */
export interface PuniGit {
  /**
   * The files git shows in the repository at `root`: tracked files, deleted or not, and
   * untracked files it does not ignore. A git that cannot run or fails, and an index holding
   * unmerged entries, is a `failure` naming the reason, never an empty or doubled list.
   */
  listVisibleFiles(root: string): PuniGitListing;
  /**
   * The entries of the index of the repository at `root`, sorted by path. An index holding
   * unmerged entries, or an entry of a mode git does not write, is a `failure` naming them.
   */
  listIndexEntries(root: string): PuniGitIndexEntriesResult;
  /**
   * The files and symlinks added, copied, modified or renamed in the index of the repository at
   * `root`, the one a commit being made uses when this runs in its hook; a gitlink, which has no
   * text, is not one.
   */
  listStagedFiles(root: string): PuniGitListing;
  /** The text the index {@link listStagedFiles} reads holds for `path`. */
  readStagedText(root: string, path: string): PuniGitText;
  /**
   * The abbreviated hash of the commit `HEAD` names in the repository at `root`, as its text; a
   * repository with no commit is a `failure`.
   */
  readHeadCommit(root: string): PuniGitText;
  /** The full hash of the commit `HEAD` names in the repository at `root`, as its text. */
  readFullHead(root: string): PuniGitText;
  /** The paths of the regular files `commit` holds, relative to the top of its repository. */
  listCommittedFiles(root: string, commit: string): PuniGitListing;
  /** The blob `commit` holds at `path`, relative to the top of the repository. */
  findCommittedBlob(root: string, commit: string, path: string): PuniGitBlobResult;
  /** The URLs `remote.<remote>.url` is set to in the repository at `root`, none set a `failure`. */
  readRemoteUrls(root: string, remote: string): PuniGitUrls;
  /** The worktrees of the repository at `root`, any of them: the main worktree first. */
  listWorktrees(root: string): PuniGitWorktreesResult;
  /**
   * The branches of the repository at `root` under `prefix`, a ref path matched up to a slash
   * (`resources` holds `resources/a`, not `resourcesa`), sorted; with `unmerged`, only those
   * holding a commit the `HEAD` of `root` lacks.
   */
  listBranches(root: string, prefix: string, filter: 'all' | 'unmerged'): PuniGitBranches;
  /**
   * The paths `git status` shows changed in the worktree at `root`: staged, unstaged and
   * untracked files it does not ignore; none for a clean worktree.
   */
  listChangedFiles(root: string): PuniGitListing;
  /**
   * The merge commits `git log` reaches from `revisions` in the repository at `root`, a revision
   * or range such as `main` or `<hash>^1..<hash>`, following `ancestry`; an unknown revision is
   * a `failure`.
   */
  listMerges(root: string, revisions: string, ancestry: PuniGitAncestry): PuniGitMergesResult;
  /**
   * The commits `head` reaches and `base` does not in the repository at `root`, as
   * `git log base..head` lists them, oldest first, each with the lines it adds, read as text
   * whatever attributes the repository gives a path. A `base` or `head` naming no commit is
   * `unknown`, naming it.
   */
  listCommits(root: string, base: string, head: string): PuniGitCommitsResult;
  /** The paths of the commit `fullHash` of the repository at `root`; a renamed file is its old path and its new one. */
  listCommitPaths(root: string, fullHash: string): PuniGitCommitPaths;
  /** Adds a worktree at `path`, checking out a new `branch` that starts at the commit `from`. */
  addWorktree(root: string, path: string, branch: string, from: string): PuniGitChangeResult;
  /**
   * Adds a worktree at `path` with `HEAD` detached at `commit`, its files as committed whatever
   * `core.autocrlf` this host sets.
   */
  addDetachedWorktree(root: string, path: string, commit: string): PuniGitChangeResult;
  /**
   * Removes the worktree at `path`; refused for a worktree with changes unless `force`, which
   * discards them.
   */
  removeWorktree(root: string, path: string, force: boolean): PuniGitChangeResult;
  /**
   * Deletes `branch`; refused for a branch not merged into `HEAD` unless `force`, which discards
   * its commits.
   */
  deleteBranch(root: string, branch: string, force: boolean): PuniGitChangeResult;
  /**
   * The text `commit` holds for `path`, relative to the top of the repository. A `commit` git does
   * not have, and a `path` that is not normalised, are failures.
   */
  readCommittedText(root: string, commit: string, path: string): PuniGitCommittedText;
  /**
   * The default branch of `remote`, the name of a configured remote, and its tip, both as the
   * remote has them now: the branch is fetched. Never asks for a credential.
   */
  fetchDefaultBranch(root: string, remote: string): PuniGitRemoteTip;
  /**
   * The {@link PuniGitRemoteDestinations} of `remote`, the name of a configured remote, as
   * `remote.<name>.pushurl` and the URL rewriting of the configuration make them.
   */
  readRemoteDestinations(root: string, remote: string): PuniGitRemoteDestinations;
  /**
   * The regular files the `HEAD` of the worktree at `root`, its top directory, holds at or below
   * `paths` whose bytes in the worktree are not those of the commit, as an end-of-line or smudge
   * filter makes them.
   */
  listAltered(root: string, paths: readonly string[]): PuniGitListing;
  /**
   * Commits the files at `paths`, relative to the top of the worktree at `root`, as they are there,
   * a deleted one as its deletion, and nothing else that is staged. A path that is not normalised,
   * a directory, and any path whose commit would change another are refused. The repository's hooks
   * run, as its main checkout would run them; a refused commit may leave `paths` staged. A commit
   * that holds other bytes of them than the files had, or changes another path, as a hook or a
   * filter makes it, is a failure naming the path; `HEAD` is then left at it. A worktree whose `HEAD`
   * names no commit to build on is a failure.
   */
  commitPaths(root: string, paths: readonly string[], message: string): PuniGitNewCommit;
  /**
   * Pushes `commit`, with the ancestors `remote` lacks, as the new tip of `branch`, in place of
   * exactly `base`, of which `commit` must be a fast-forward; no other ref is pushed. A branch at
   * another commit, behind `base` or ahead of it, is left there. Never asks for a credential. The
   * repository's hooks run.
   */
  pushCommit(
    root: string,
    remote: string,
    branch: string,
    base: string,
    commit: string,
  ): PuniGitPushResult;
  /**
   * Moves `branch`, which the worktree at `root` must have checked out, forward to `commit`, with
   * its files. Refused when that is not a fast-forward, or would overwrite a changed, untracked or
   * ignored file.
   */
  fastForward(root: string, branch: string, commit: string): PuniGitChangeResult;
}
