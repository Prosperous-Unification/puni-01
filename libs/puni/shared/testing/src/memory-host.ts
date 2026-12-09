import { dirname, posix } from 'node:path';
import { DiBag } from 'di-bag';
import { createCountingIds, createManualTimers } from './timers';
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
  PuniIds,
  PuniPathKind,
  PuniTimers,
  PuniProcessOutcome,
  PuniProcessRunner,
} from '@puni-monorepo/shared-ports';
import { PuniMemoryFileFailed } from './failures';

export type PuniMemoryNode = string | { readonly symlink: string } | { readonly directory: true };

export type PuniMemoryTree = Readonly<Record<string, PuniMemoryNode>>;

export type PuniMemoryStagedTexts = Readonly<Record<string, string>>;

export interface PuniMemoryHostOptions {
  readonly gitFailure?: string;
  readonly staged?: PuniMemoryStagedTexts;
  readonly gitlinks?: readonly string[];
  readonly processes?: Readonly<Record<string, PuniProcessOutcome>>;
  readonly attached?: Readonly<Record<string, number>>;
  readonly heads?: Readonly<Record<string, string>>;
  readonly changed?: Readonly<Record<string, readonly string[]>>;
  readonly unmerged?: readonly string[];
  readonly now?: Date;
  readonly home?: string;
  readonly modified?: Readonly<Record<string, Date>>;
  readonly merges?: Readonly<Record<string, Readonly<Record<string, readonly PuniGitMerge[]>>>>;
  readonly commits?: Readonly<Record<string, Readonly<Record<string, readonly PuniGitCommit[]>>>>;
}

export const fixedInstant = new Date('2031-04-05T23:30:00Z');

export const memoryHome = '/home/puni';

function requireAbsolute(path: string): string {
  if (!posix.isAbsolute(path)) {
    throw new Error(`${path} is not an absolute path; the file system changes only absolute paths`);
  }
  return path;
}

export function createMemoryFileSystem(
  tree: PuniMemoryTree,
  options: Pick<PuniMemoryHostOptions, 'home' | 'modified'> = {},
): PuniFileSystem & {
  readonly nodes: Map<string, PuniMemoryNode>;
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
    if (depth > 8) throw new PuniMemoryFileFailed({ details: { code: 'ELOOP', path } });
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
    throw new PuniMemoryFileFailed({
      details: { code: isDirectory(target) ? 'EISDIR' : 'ENOENT', path },
    });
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
      if (kindAt(target) === 'absent')
        throw new PuniMemoryFileFailed({ details: { code: 'ENOENT', path } });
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
      throw new PuniMemoryFileFailed({
        details: { code: kindAt(path) === 'absent' ? 'ENOENT' : 'EINVAL', path },
      });
    },
    list(path): PuniDirectoryEntry[] {
      if (!isDirectory(path)) throw new PuniMemoryFileFailed({ details: { code: 'ENOENT', path } });
      const names = new Set<string>();
      for (const key of nodes.keys()) {
        if (key.startsWith(`${path}/`)) names.add(key.slice(path.length + 1).split('/')[0] ?? '');
      }
      return [...names].sort().map((name) => {
        const kind = kindAt(posix.join(path, name));
        if (kind === 'absent')
          throw new PuniMemoryFileFailed({
            details: { code: 'ENOENT', path: posix.join(path, name) },
          });
        return { name, kind };
      });
    },
    write(path, text) {
      nodes.set(requireAbsolute(path), text);
    },
    append(path, text) {
      if (kindAt(follow(dirname(requireAbsolute(path)))) !== 'directory') {
        throw new PuniMemoryFileFailed({ details: { code: 'ENOENT', path } });
      }
      const target = follow(path);
      nodes.set(target, kindAt(target) === 'absent' ? text : `${readText(target)}${text}`);
    },
    withLock(path, work) {
      requireAbsolute(path);
      return work();
    },
    remove(path) {
      if (kindAt(requireAbsolute(path)) === 'absent')
        throw new PuniMemoryFileFailed({ details: { code: 'ENOENT', path } });
      if (kindAt(path) === 'directory')
        throw new PuniMemoryFileFailed({ details: { code: 'EISDIR', path } });
      nodes.delete(path);
    },
    writeNew(path, text) {
      if (kindAt(requireAbsolute(path)) !== 'absent')
        throw new PuniMemoryFileFailed({ details: { code: 'EEXIST', path } });
      if (kindAt(follow(dirname(path))) !== 'directory')
        throw new PuniMemoryFileFailed({ details: { code: 'ENOENT', path } });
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
      if (kindAt(requireAbsolute(path)) !== 'absent')
        throw new PuniMemoryFileFailed({ details: { code: 'EEXIST', path } });
      nodes.set(path, { symlink: target });
    },
  };
}

/** Reading, making and pushing a commit, and adding a detached worktree, always fail. */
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
    removeWorktree(root, path, { force = false } = {}): PuniGitChangeResult {
      const repository = open(root);
      const index = repository.worktrees.findIndex((worktree) => worktree.path === path);
      if (index <= 0) return { failure: `${path} is not a linked worktree` };
      if (!force && changedIn(path).length > 0) return { failure: `${path} has changes` };
      repository.worktrees.splice(index, 1);
      fileSystem.removeTree(path);
      return { changed: true };
    },
    deleteBranch(root, branch, { force = false } = {}): PuniGitChangeResult {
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

export function createMemoryHost(tree: PuniMemoryTree, options: PuniMemoryHostOptions = {}) {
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
  const timers = createManualTimers();
  const ids = createCountingIds();
  const services = {
    fileSystem: (): PuniFileSystem => fileSystem,
    git: (): PuniGit => git,
    processRunner: (): PuniProcessRunner => processRunner,
    clock: (): PuniClock => clock,
    timers: (): PuniTimers => timers.timers,
    ids: (): PuniIds => ids,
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
      ids: DiBag.providerWithLifetime({ provider: services.ids, lifetime: shared }),
    },
  };
}

const shared = 'singleton:one-per-container-tree';

export type PuniMemoryHost = ReturnType<typeof createMemoryHost>;
