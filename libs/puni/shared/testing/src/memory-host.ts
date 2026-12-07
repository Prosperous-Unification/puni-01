import { dirname, posix } from 'node:path';
import { DiBag } from 'di-bag';
import { manualTimers } from './timers';
import type {
  PuniAttachedProcessOutcome,
  PuniClock,
  PuniDirectoryEntry,
  PuniFileSystem,
  PuniGit,
  PuniGitBranches,
  PuniGitChangeResult,
  PuniGitCommit,
  PuniGitCommitsResult,
  PuniGitIndexEntriesResult,
  PuniGitIndexEntry,
  PuniGitListing,
  PuniGitMerge,
  PuniGitMergesResult,
  PuniGitText,
  PuniGitWorktree,
  PuniPathKind,
  PuniTimers,
  PuniProcessOutcome,
  PuniProcessRunner,
} from '@puni-monorepo/shared-ports';

/** One node of a memory tree: a file's text, a symlink's target, or an empty directory. */
export type PuniMemoryNode = string | { readonly symlink: string } | { readonly directory: true };

/** A memory tree by absolute POSIX path; every parent directory of a node exists implicitly. */
export type PuniMemoryTree = Readonly<Record<string, PuniMemoryNode>>;

/** Staged file texts by absolute POSIX path. */
export type PuniMemoryStagedTexts = Readonly<Record<string, string>>;

/** How a memory host answers git and child processes. */
export interface PuniMemoryHostOptions {
  /** Every git listing fails with this reason. */
  readonly gitFailure?: string;
  /** The text the git index holds for each staged file, by absolute path. */
  readonly staged?: PuniMemoryStagedTexts;
  /**
   * The index entries that are gitlinks, by absolute path: listed in place of whatever the tree
   * holds there, and below it nothing.
   */
  readonly gitlinks?: readonly string[];
  /** The outcome of each argument vector, keyed by its words joined with spaces. */
  readonly processes?: Readonly<Record<string, PuniProcessOutcome>>;
  /**
   * The exit code of each argument vector run attached, keyed by its words joined with spaces;
   * any other vector is unstarted.
   */
  readonly attached?: Readonly<Record<string, number>>;
  /** The abbreviated `HEAD` commit of each repository by its absolute root; any other has none. */
  readonly heads?: Readonly<Record<string, string>>;
  /**
   * The files `git status` shows changed in each worktree, by its absolute path; read at each
   * call, so a test may change it after the host is made. Any other worktree is clean.
   */
  readonly changed?: Readonly<Record<string, readonly string[]>>;
  /**
   * The branches holding a commit `HEAD` lacks; read at each call. Any other branch is merged.
   */
  readonly unmerged?: readonly string[];
  /** The instant the clock always reads; {@link fixedInstant} when not given. */
  readonly now?: Date;
  /** The home directory; {@link memoryHome} when not given. */
  readonly home?: string;
  /** When each file was last modified, by absolute path; any other file at {@link fixedInstant}. */
  readonly modified?: Readonly<Record<string, Date>>;
  /**
   * The merges `git log` lists in each repository by its absolute root, then by
   * `<ancestry> <revisions>`, newest first; any other revision is unknown.
   */
  readonly merges?: Readonly<Record<string, Readonly<Record<string, readonly PuniGitMerge[]>>>>;
  /**
   * The commits `git log` lists in each repository by its absolute root, then by
   * `<base>..<head>`, oldest first; any other range names an unknown `head`.
   */
  readonly commits?: Readonly<Record<string, Readonly<Record<string, readonly PuniGitCommit[]>>>>;
}

/** The instant a memory host's clock reads unless told otherwise. */
export const fixedInstant = new Date('2031-04-05T23:30:00Z');

/** The home directory of a memory host unless told otherwise. */
export const memoryHome = '/home/puni';

/** A failure of the memory file system, carrying the `code` the runtime's own error would. */
class MemoryFileError extends Error {
  override readonly name = 'MemoryFileError';
  readonly code: string;

  constructor(code: string, path: string) {
    super(`${code}: ${path}`);
    this.code = code;
  }
}

/**
 * `path`, which a method changing the memory file system is given.
 *
 * @throws Error, worded as the node adapter's `PuniPathNotAbsolute`, when it is relative.
 */
function requireAbsolute(path: string): string {
  if (!posix.isAbsolute(path)) {
    throw new Error(`${path} is not an absolute path; the file system changes only absolute paths`);
  }
  return path;
}

/**
 * A mutable in-memory file system over `tree`, keeping the {@link PuniFileSystem} contract the node
 * adapter keeps. A symlink's target resolves from the link's directory; more than eight links in
 * a row are a loop (`ELOOP`); reading a missing path throws `ENOENT` and a directory `EISDIR`.
 * Files were last modified as `options.modified` says, else at {@link fixedInstant}; the home
 * directory is `options.home`, else {@link memoryHome}.
 */
export function createMemoryFileSystem(
  tree: PuniMemoryTree,
  options: Pick<PuniMemoryHostOptions, 'home' | 'modified'> = {},
): PuniFileSystem & {
  readonly nodes: Map<string, PuniMemoryNode>;
  /**
   * Removes the node at `path` and everything below it: the fake's own step for what git does
   * when it removes a linked worktree, since the file-system port removes nothing.
   */
  removeTree(path: string): void;
} {
  const nodes = new Map<string, PuniMemoryNode>(Object.entries(tree));
  const isDirectory = (path: string): boolean => {
    const node = nodes.get(path);
    if (typeof node === 'object' && 'directory' in node) return true;
    return [...nodes.keys()].some((key) => key.startsWith(`${path === '/' ? '' : path}/`));
  };
  const follow = (path: string, depth = 0): string => {
    const node = nodes.get(path);
    if (typeof node !== 'object' || !('symlink' in node)) return path;
    if (depth > 8) throw new MemoryFileError('ELOOP', path);
    return follow(posix.resolve(dirname(path), node.symlink), depth + 1);
  };
  const kindAt = (path: string): PuniPathKind => {
    const node = nodes.get(path);
    if (typeof node === 'string') return 'file';
    if (node !== undefined && 'symlink' in node) return 'symlink';
    return isDirectory(path) ? 'directory' : 'absent';
  };
  const readText = (path: string): string => {
    const target = follow(path);
    const node = nodes.get(target);
    if (typeof node === 'string') return node;
    throw new MemoryFileError(isDirectory(target) ? 'EISDIR' : 'ENOENT', path);
  };
  return {
    nodes,
    readText,
    *readLines(path) {
      const lines = readText(path).split('\n');
      if (lines.at(-1) === '') lines.pop();
      yield* lines;
    },
    readModifiedTime(path) {
      const target = follow(path);
      if (kindAt(target) === 'absent') throw new MemoryFileError('ENOENT', path);
      return new Date(options.modified?.[target] ?? fixedInstant);
    },
    homeDirectory: () => options.home ?? memoryHome,
    stat: (path, links) => kindAt(links === 'follow' ? follow(path) : path),
    exists(path) {
      try {
        return kindAt(follow(path)) !== 'absent';
      } catch {
        return false;
      }
    },
    readLink(path) {
      const node = nodes.get(path);
      if (typeof node === 'object' && 'symlink' in node) return node.symlink;
      throw new MemoryFileError(kindAt(path) === 'absent' ? 'ENOENT' : 'EINVAL', path);
    },
    list(path): PuniDirectoryEntry[] {
      if (!isDirectory(path)) throw new MemoryFileError('ENOENT', path);
      const names = new Set<string>();
      for (const key of nodes.keys()) {
        if (key.startsWith(`${path}/`)) names.add(key.slice(path.length + 1).split('/')[0] ?? '');
      }
      return [...names].sort().map((name) => {
        const kind = kindAt(posix.join(path, name));
        if (kind === 'absent') throw new MemoryFileError('ENOENT', posix.join(path, name));
        return { name, kind };
      });
    },
    write(path, text) {
      nodes.set(requireAbsolute(path), text);
    },
    append(path, text) {
      if (kindAt(follow(dirname(requireAbsolute(path)))) !== 'directory') {
        throw new MemoryFileError('ENOENT', path);
      }
      const target = follow(path);
      nodes.set(target, kindAt(target) === 'absent' ? text : `${readText(target)}${text}`);
    },
    withLock(path, work) {
      requireAbsolute(path);
      return work();
    },
    remove(path) {
      if (kindAt(requireAbsolute(path)) === 'absent') throw new MemoryFileError('ENOENT', path);
      if (kindAt(path) === 'directory') throw new MemoryFileError('EISDIR', path);
      nodes.delete(path);
    },
    writeNew(path, text) {
      if (kindAt(requireAbsolute(path)) !== 'absent') throw new MemoryFileError('EEXIST', path);
      if (kindAt(follow(dirname(path))) !== 'directory') throw new MemoryFileError('ENOENT', path);
      nodes.set(path, text);
    },
    removeTree(path) {
      requireAbsolute(path);
      for (const key of [...nodes.keys()]) {
        if (key === path || key.startsWith(`${path}/`)) nodes.delete(key);
      }
    },
    makeDirectory(path) {
      if (!isDirectory(requireAbsolute(path))) nodes.set(path, { directory: true });
    },
    makeLink(path, target) {
      if (kindAt(requireAbsolute(path)) !== 'absent') throw new MemoryFileError('EEXIST', path);
      nodes.set(path, { symlink: target });
    },
  };
}

/**
 * A git that shows every file and symlink of `fileSystem` below the root, ignoring nothing, and
 * holds `staged` in its index, or fails every listing with `failure`. Each path of
 * `history.gitlinks` it shows and indexes as a gitlink, and nothing below it; its other index
 * entries are those files and symlinks. Each repository starts
 * with one worktree, its root on the branch `main`; added worktrees are directories of
 * `fileSystem`, their changes, unmerged branches, merges and commits as `history` says. Reading,
 * making and pushing a commit, and adding a detached worktree, always fail.
 */
export function createMemoryGit(
  fileSystem: ReturnType<typeof createMemoryFileSystem>,
  failure?: string,
  staged: PuniMemoryStagedTexts = {},
  heads: Readonly<Record<string, string>> = {},
  history: Pick<
    PuniMemoryHostOptions,
    'changed' | 'unmerged' | 'merges' | 'commits' | 'gitlinks'
  > = {},
): PuniGit {
  const gitlinks = history.gitlinks ?? [];
  const isBelowGitlink = (path: string): boolean =>
    gitlinks.some((link) => path === link || path.startsWith(`${link}/`));
  const repositories = new Map<string, { worktrees: PuniGitWorktree[]; branches: Set<string> }>();
  const open = (root: string) => {
    for (const repository of repositories.values()) {
      if (repository.worktrees.some((worktree) => worktree.path === root)) return repository;
    }
    const created = { worktrees: [{ path: root, branch: 'main' }], branches: new Set(['main']) };
    repositories.set(root, created);
    return created;
  };
  const changedIn = (path: string): readonly string[] => history.changed?.[path] ?? [];
  const isUnmerged = (branch: string): boolean => history.unmerged?.includes(branch) ?? false;
  const unheld = (): { readonly failure: string } => ({
    failure: 'the memory git holds no commits and no remotes',
  });
  return {
    addDetachedWorktree: unheld,
    readCommittedText: unheld,
    readFullHead: unheld,
    listCommittedFiles: unheld,
    findCommittedBlob: unheld,
    readRemoteUrls: unheld,
    fetchDefaultBranch: unheld,
    readRemoteDestinations: unheld,
    listAltered: unheld,
    commitPaths: unheld,
    pushCommit: unheld,
    fastForward: unheld,
    listWorktrees: (root) => ({ worktrees: [...open(root).worktrees] }),
    listBranches(root, prefix, filter): PuniGitBranches {
      const branches = [...open(root).branches]
        .filter((name) => name === prefix || name.startsWith(`${prefix}/`))
        .filter((name) => filter === 'all' || isUnmerged(name))
        .sort();
      return { branches };
    },
    listChangedFiles: (root) => ({ files: [...changedIn(root)] }),
    addWorktree(root, path, branch): PuniGitChangeResult {
      const repository = open(root);
      if (repository.branches.has(branch)) return { failure: `a branch named ${branch} exists` };
      if (fileSystem.exists(path)) return { failure: `${path} already exists` };
      repository.worktrees.push({ path, branch });
      repository.branches.add(branch);
      fileSystem.makeDirectory(path);
      return { changed: true };
    },
    removeWorktree(root, path, force): PuniGitChangeResult {
      const repository = open(root);
      const index = repository.worktrees.findIndex((worktree) => worktree.path === path);
      if (index <= 0) return { failure: `${path} is not a linked worktree` };
      if (!force && changedIn(path).length > 0) return { failure: `${path} has changes` };
      repository.worktrees.splice(index, 1);
      fileSystem.removeTree(path);
      return { changed: true };
    },
    deleteBranch(root, branch, force): PuniGitChangeResult {
      const repository = open(root);
      if (!repository.branches.has(branch)) return { failure: `no branch named ${branch}` };
      if (repository.worktrees.some((worktree) => worktree.branch === branch)) {
        return { failure: `${branch} is checked out` };
      }
      if (!force && isUnmerged(branch)) return { failure: `${branch} is not fully merged` };
      repository.branches.delete(branch);
      return { changed: true };
    },
    listMerges(root, revisions, ancestry): PuniGitMergesResult {
      const merges = history.merges?.[root]?.[`${ancestry} ${revisions}`];
      return merges === undefined
        ? { failure: `unknown revision ${revisions} in ${root}` }
        : { merges: [...merges] };
    },
    listCommits(root, base, head): PuniGitCommitsResult {
      if (failure !== undefined) return { failure };
      const commits = history.commits?.[root]?.[`${base}..${head}`];
      return commits === undefined ? { unknown: head } : { commits: [...commits] };
    },
    listCommitPaths: () => ({ failure: 'the memory git holds no commit paths' }),
    readHeadCommit(root): PuniGitText {
      const head = heads[root];
      return head === undefined ? { failure: `${root} has no commit` } : { text: head };
    },
    listStagedFiles(root): PuniGitListing {
      if (failure !== undefined) return { failure };
      const files = Object.keys(staged)
        .filter((path) => path.startsWith(`${root}/`))
        .map((path) => path.slice(root.length + 1))
        .sort();
      return { files };
    },
    readStagedText(root, path): PuniGitText {
      const text = staged[posix.join(root, path)];
      return text === undefined ? { failure: `${path} is not staged` } : { text };
    },
    listIndexEntries(root): PuniGitIndexEntriesResult {
      if (failure !== undefined) return { failure };
      const entries: PuniGitIndexEntry[] = [];
      for (const [path, node] of fileSystem.nodes) {
        if (!path.startsWith(`${root}/`)) continue;
        if (isBelowGitlink(path)) continue;
        const relative = path.slice(root.length + 1);
        if (typeof node === 'string') entries.push({ path: relative, kind: 'file' });
        else if ('symlink' in node) {
          entries.push({ path: relative, kind: 'symlink', target: node.symlink });
        }
      }
      for (const link of gitlinks) {
        if (link.startsWith(`${root}/`)) {
          entries.push({ path: link.slice(root.length + 1), kind: 'gitlink' });
        }
      }
      return { entries: entries.sort((left, right) => (left.path < right.path ? -1 : 1)) };
    },
    listVisibleFiles(root): PuniGitListing {
      if (failure !== undefined) return { failure };
      const files = [...fileSystem.nodes]
        .filter(
          ([path, node]) =>
            path.startsWith(`${root}/`) &&
            !isBelowGitlink(path) &&
            !(typeof node === 'object' && 'directory' in node),
        )
        .map(([path]) => path)
        .concat(gitlinks.filter((link) => link.startsWith(`${root}/`)))
        .map((path) => path.slice(root.length + 1))
        .sort();
      return { files };
    },
  };
}

/**
 * A process runner that answers from `processes`, awaited or not, and, run attached, from
 * `attached`, leaving any other command unstarted. Every attached argument vector is appended to `attachedRuns` as given.
 */
export function createMemoryProcessRunner(
  processes: Readonly<Record<string, PuniProcessOutcome>> = {},
  attached: Readonly<Record<string, number>> = {},
): PuniProcessRunner & { readonly attachedRuns: (readonly string[])[] } {
  const unstarted = (argv: readonly string[]) =>
    ({ kind: 'unstarted', reason: `${argv.join(' ')} is not in the memory host` }) as const;
  const attachedRuns: (readonly string[])[] = [];
  return {
    attachedRuns,
    run: (argv) => processes[argv.join(' ')] ?? unstarted(argv),
    runAwaited: (argv) => Promise.resolve(processes[argv.join(' ')] ?? unstarted(argv)),
    runAttached(argv): PuniAttachedProcessOutcome {
      attachedRuns.push([...argv]);
      const exitCode = attached[argv.join(' ')];
      return exitCode === undefined ? unstarted(argv) : { kind: 'exited', exitCode };
    },
  };
}

/**
 * The host services a module needs, all in memory over `tree`: providers for `fileSystem`,
 * `git`, `processRunner` and a fixed `clock`, to pass to `withServices`, and the same as
 * singletons in `providers`, to put in place of the machine's in a container. `fileSystem` is shared,
 * so writes are visible to git and to the test through {@link PuniMemoryHost.nodes}; every attached
 * run is in {@link PuniMemoryHost.attachedRuns}.
 */
export function memoryHost(tree: PuniMemoryTree, options: PuniMemoryHostOptions = {}) {
  const fileSystem = createMemoryFileSystem(tree, options);
  const git = createMemoryGit(
    fileSystem,
    options.gitFailure,
    options.staged,
    options.heads,
    options,
  );
  const processRunner = createMemoryProcessRunner(options.processes, options.attached);
  const now = options.now ?? fixedInstant;
  const clock: PuniClock = { now: () => new Date(now) };
  const timers = manualTimers();
  const services = {
    fileSystem: (): PuniFileSystem => fileSystem,
    git: (): PuniGit => git,
    processRunner: (): PuniProcessRunner => processRunner,
    clock: (): PuniClock => clock,
    timers: (): PuniTimers => timers.timers,
  };
  return {
    nodes: fileSystem.nodes,
    timers,
    attachedRuns: processRunner.attachedRuns,
    services,
    providers: {
      fileSystem: DiBag.providerWithLifetime({ provider: services.fileSystem, lifetime: shared }),
      git: DiBag.providerWithLifetime({ provider: services.git, lifetime: shared }),
      processRunner: DiBag.providerWithLifetime({
        provider: services.processRunner,
        lifetime: shared,
      }),
      clock: DiBag.providerWithLifetime({ provider: services.clock, lifetime: shared }),
      timers: DiBag.providerWithLifetime({ provider: services.timers, lifetime: shared }),
    },
  };
}

/** The lifetime of the machine's host services, which the memory host's providers match. */
const shared = 'singleton:one-per-container-tree';

/** What {@link memoryHost} returns. */
export type PuniMemoryHost = ReturnType<typeof memoryHost>;
