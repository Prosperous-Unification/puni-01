import { posix } from 'node:path';
import { digestDestination } from '@puni-monorepo/shared-adapters';
import type { PuniOrFailure } from '@puni-monorepo/shared-failures';
import type {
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
} from '@puni-monorepo/shared-ports';
import { readRunTrailers } from '@puni-monorepo/shared-ports';
import type { PuniMemoryFileSystem } from './memory-file-system';
import {
  blobHash,
  createMemoryHistory,
  isWithin,
  type PuniMemoryCommittedNode,
  type PuniMemoryRepository,
  sameNode,
} from './memory-git-history';
import { createMemoryIndex } from './memory-git-index';

type PuniMemoryStagedTexts = Readonly<Record<string, string>>;

type PuniGitHistoryCommit = Extract<
  ReturnType<PuniGit['listCommitHistory']>,
  { readonly commits: unknown }
>['commits'][number];

/** A commit `listCommitHistory` lists, and what it changes. */
interface PuniMemoryHistoryCommit extends PuniGitHistoryCommit {
  /**
   * The files it changes from its first parent, by repository path; `null` deletes one. A listed
   * commit holds these over what its first parent holds, a listed root commit these alone, and its
   * paths, committed files and texts are read from them.
   */
  readonly changes?: Readonly<Record<string, string | null>>;
}

export interface PuniMemoryGitOptions {
  readonly gitFailure?: string;
  /** Index texts by absolute path; below a seeded root they start that worktree's index. */
  readonly staged?: PuniMemoryStagedTexts;
  readonly gitlinks?: readonly string[];
  readonly heads?: Readonly<Record<string, string>>;
  readonly changed?: Readonly<Record<string, readonly string[]>>;
  readonly unmerged?: readonly string[];
  readonly merges?: Readonly<Record<string, Readonly<Record<string, readonly PuniGitMerge[]>>>>;
  /** By root, then by the revisions `listCommitHistory` is asked for. */
  readonly commitHistory?: Readonly<
    Record<string, Readonly<Record<string, readonly PuniMemoryHistoryCommit[]>>>
  >;
  readonly commits?: Readonly<Record<string, Readonly<Record<string, readonly PuniGitCommit[]>>>>;
  readonly repositories?: Readonly<Record<string, PuniMemoryRepository>>;
  /** Files a root no seed names holds out of its index; a seeded root's index says so itself. */
  readonly untracked?: readonly string[];
  /** Roots whose history is cut, as a `--depth` clone leaves it; none by default. */
  readonly shallowRoots?: readonly string[];
  /** Roots whose configuration marks a promisor remote, as a `--filter` clone's does; none by default. */
  readonly partialCloneRoots?: readonly string[];
}

export type PuniMemoryGit = PuniGit & { readonly stage: (absolute: string) => void };

const isNormalised = (path: string): boolean =>
  path.split('/').every((segment) => !['', '.', '..'].includes(segment));

/** Only a root `repositories` seeds holds commits and an index apart from its files. */
export function createMemoryGit(
  fileSystem: PuniMemoryFileSystem,
  options: PuniMemoryGitOptions = {},
): PuniMemoryGit {
  const { gitFailure: failure, staged = {}, heads = {} } = options;
  const gitlinks = options.gitlinks ?? [];
  const isBelowGitlink = (path: string): boolean =>
    gitlinks.some((link) => path === link || path.startsWith(`${link}/`));
  const isUntracked = (path: string): boolean => options.untracked?.includes(path) ?? false;
  const history = createMemoryHistory(fileSystem, options.repositories);
  const { open, headOf, resolve, resolved, reaches, remoteOf } = history;
  const index = createMemoryIndex(fileSystem, history);
  for (const [path, text] of Object.entries(staged)) {
    const worktree = history.worktreeHolding(path);
    worktree?.index?.set(path.slice(worktree.path.length + 1), text);
  }
  const changedIn = (root: string): readonly string[] => {
    const given = options.changed?.[root] ?? [];
    const held = index.indexAt(root);
    return held === undefined ? given : index.changed(root, held, given);
  };
  const isUnmerged = (root: string, branch: string): boolean => {
    if (options.unmerged?.includes(branch) === true) return true;
    const tip = open(root).branches.get(branch);
    const head = headOf(root);
    return tip !== undefined && head !== undefined && !reaches(head, tip);
  };
  const listedCommit = (root: string, hash: string): PuniMemoryHistoryCommit | undefined =>
    Object.values(options.commitHistory?.[root] ?? {})
      .flat()
      .find((commit) => commit.hash === hash);
  /** What a listed commit holds: its changes over each first parent listed before it. */
  const listedTree = (root: string, listed: PuniMemoryHistoryCommit): Map<string, string> => {
    const [first] = listed.parents;
    const parent = first === undefined ? undefined : listedCommit(root, first);
    const tree = parent === undefined ? new Map<string, string>() : listedTree(root, parent);
    for (const [path, text] of Object.entries(listed.changes ?? {})) {
      if (text === null) tree.delete(path);
      else tree.set(path, text);
    }
    return tree;
  };
  const listFiles = (
    root: string,
    revision: string,
    specs: readonly string[] = [],
  ): PuniOrFailure<{
    readonly listed: readonly (readonly [string, PuniMemoryCommittedNode])[];
  }> => {
    const at = resolved(root, revision);
    if ('failure' in at) return at;
    const listed = [...at.commit.files]
      .filter(([path]) => specs.length === 0 || specs.some((spec) => isWithin(path, spec)))
      .sort(([left], [right]) => (left < right ? -1 : 1));
    return { listed };
  };
  const plainFiles = (root: string): string[] =>
    [...fileSystem.nodes]
      .filter(
        ([path, node]) =>
          path.startsWith(`${root}/`) &&
          !isBelowGitlink(path) &&
          !(typeof node === 'object' && 'directory' in node),
      )
      .map(([path]) => path)
      .concat(gitlinks.filter((link) => link.startsWith(`${root}/`)))
      .map((path) => path.slice(root.length + 1));
  return {
    stage: (absolute) => {
      index.stage(absolute);
    },
    readFullHead(root): PuniGitText {
      const head = headOf(root);
      return head === undefined ? { failure: `${root} has no commit` } : { text: head };
    },
    readHeadCommit(root): PuniGitText {
      const head = heads[root] ?? headOf(root)?.slice(0, 7);
      return head === undefined ? { failure: `${root} has no commit` } : { text: head };
    },
    listCommittedFiles(root, commit): PuniGitListing {
      const listed = listedCommit(root, commit);
      if (listed !== undefined) return { files: [...listedTree(root, listed).keys()].sort() };
      const at = listFiles(root, commit);
      if ('failure' in at) return at;
      return { files: at.listed.filter(([, node]) => typeof node === 'string').map(([p]) => p) };
    },
    findCommittedBlob(root, commit, path) {
      const at = resolved(root, commit);
      if ('failure' in at) return at;
      const node = at.commit.files.get(path);
      return typeof node === 'string' ? { blob: blobHash(node) } : { absent: true };
    },
    readCommittedText(root, commit, path) {
      if (!isNormalised(path)) return { failure: `${path} is not a normalised path` };
      const listed = listedCommit(root, commit);
      if (listed !== undefined) {
        const text = listedTree(root, listed).get(path);
        return text === undefined ? { absent: true } : { text };
      }
      const at = resolved(root, commit);
      if ('failure' in at) return at;
      const node = at.commit.files.get(path);
      if (typeof node === 'string') return { text: node };
      if (node !== undefined) return { irregular: true };
      const isTree = [...at.commit.files.keys()].some((held) => held.startsWith(`${path}/`));
      return isTree ? { irregular: true } : { absent: true };
    },
    listCommitPaths(root, fullHash) {
      const listed = listedCommit(root, fullHash);
      if (listed !== undefined) {
        return { parents: [...listed.parents], paths: Object.keys(listed.changes ?? {}).sort() };
      }
      const at = resolved(root, fullHash);
      if ('failure' in at) return at;
      const [first] = at.commit.parents;
      const before = history.commitOf(first)?.files ?? new Map<string, PuniMemoryCommittedNode>();
      const paths = new Set([...before.keys(), ...at.commit.files.keys()]);
      const changed = [...paths].filter(
        (path) => !sameNode(before.get(path), at.commit.files.get(path)),
      );
      return { parents: [...at.commit.parents], paths: changed.sort() };
    },
    isShallowRepository: (root) => ({ isShallow: options.shallowRoots?.includes(root) === true }),
    isPartialClone: (root) => ({ isPartial: options.partialCloneRoots?.includes(root) === true }),
    containsCommit(root, tip, commit) {
      const descendant = resolved(root, tip);
      if ('failure' in descendant) return descendant;
      const ancestor = resolved(root, commit);
      if ('failure' in ancestor) return ancestor;
      return { holds: reaches(descendant.hash, ancestor.hash) };
    },
    readRemoteUrls(root, remote) {
      const urls = open(root).remotes.get(remote);
      return urls === undefined
        ? { failure: `${root} has no remote named ${remote}` }
        : { urls: [...urls] };
    },
    readRemoteDestinations(root, remote) {
      const urls = open(root).remotes.get(remote);
      if (urls === undefined) return { failure: `${root} has no remote named ${remote}` };
      const digests = urls.map(digestDestination);
      return { fetch: digests, push: [...digests] };
    },
    fetchDefaultBranch(root, remote) {
      const found = remoteOf(root, remote);
      if ('failure' in found) return found;
      const branch = found.target.worktrees[0]?.branch ?? 'main';
      const commit = found.target.branches.get(branch);
      return commit === undefined
        ? { failure: `the remote ${remote} names no default branch` }
        : { branch, commit };
    },
    pushCommit(root, { remote, branch, base, commit }) {
      const at = resolved(root, commit);
      if ('failure' in at) return at;
      const from = resolved(root, base);
      if ('failure' in from) return from;
      if (!reaches(at.hash, from.hash)) {
        return { failure: `${commit} is not a fast-forward of ${base}` };
      }
      const found = remoteOf(root, remote);
      if ('failure' in found) return found;
      if (found.target.branches.get(branch) !== from.hash) return { moved: true };
      if (found.target.worktrees.some((worktree) => worktree.branch === branch)) {
        return { failure: `the remote ${remote} has ${branch} checked out` };
      }
      found.target.branches.set(branch, at.hash);
      open(root).tracking.set(`${remote}/${branch}`, at.hash);
      return { pushed: true };
    },
    fastForward: (root, branch, commit) => index.fastForward(root, branch, commit),
    listAltered(root, paths): PuniGitListing {
      const at = listFiles(root, 'HEAD', paths);
      if ('failure' in at) return at;
      const files: string[] = [];
      for (const [path, node] of at.listed) {
        if (typeof node !== 'string') continue;
        const now = fileSystem.nodes.get(posix.join(root, path));
        if (typeof now !== 'string') return { failure: `${path} cannot be read in ${root}` };
        if (now !== node) files.push(path);
      }
      return { files };
    },
    commitPaths: (root, paths, message, publication) =>
      index.commitPaths(root, paths, message, publication),
    listCommitRuns(root, commit) {
      const message = history.commitOf(commit)?.message;
      return message === undefined
        ? { failure: `${root} holds no commit ${commit} this git made` }
        : { runs: readRunTrailers(message) };
    },
    listWorktrees: (root) => ({
      worktrees: open(root).worktrees.map(({ path, branch, detached }) =>
        detached === undefined && branch !== undefined ? { path, branch } : { path },
      ),
    }),
    listBranches(root, prefix, filter): PuniGitBranches {
      const branches = [...open(root).branches.keys()]
        .filter((name) => name === prefix || name.startsWith(`${prefix}/`))
        .filter((name) => filter === 'all' || isUnmerged(root, name))
        .sort();
      return { branches };
    },
    listChangedFiles: (root) => ({ files: [...changedIn(root)] }),
    addWorktree(root, path, branch, from): PuniGitChangeResult {
      const repository = open(root);
      if (repository.branches.has(branch)) return { failure: `a branch named ${branch} exists` };
      if (fileSystem.exists(path)) return { failure: `${path} already exists` };
      const tip = resolve(root, from);
      // A repository holding no commit records no tip, so a branch of it starts at none.
      if (tip === undefined && history.holdsCommits(root)) {
        return { failure: `${from} names no commit in ${root}` };
      }
      repository.branches.set(branch, tip);
      history.addWorktree(root, { path, branch }, tip);
      return { changed: true };
    },
    addDetachedWorktree(root, path, commit): PuniGitChangeResult {
      const at = resolved(root, commit);
      if ('failure' in at) return at;
      const isEmpty =
        fileSystem.stat(path, 'follow') === 'directory' && fileSystem.list(path).length === 0;
      if (fileSystem.exists(path) && !isEmpty) return { failure: `${path} already exists` };
      history.addWorktree(root, { path, detached: at.hash }, at.hash);
      return { changed: true };
    },
    removeWorktree(root, path, { force = false } = {}): PuniGitChangeResult {
      const repository = open(root);
      const found = repository.worktrees.findIndex((worktree) => worktree.path === path);
      if (found <= 0) return { failure: `${path} is not a linked worktree` };
      if (!force && changedIn(path).length > 0) return { failure: `${path} has changes` };
      repository.worktrees.splice(found, 1);
      fileSystem.removeTree(path);
      return { changed: true };
    },
    deleteBranch(root, branch, { force = false } = {}): PuniGitChangeResult {
      const repository = open(root);
      if (!repository.branches.has(branch)) return { failure: `no branch named ${branch}` };
      if (repository.worktrees.some((worktree) => worktree.branch === branch)) {
        return { failure: `${branch} is checked out` };
      }
      if (!force && isUnmerged(root, branch)) return { failure: `${branch} is not fully merged` };
      repository.branches.delete(branch);
      return { changed: true };
    },
    listMerges(root, revisions, ancestry): PuniGitMergesResult {
      const merges = options.merges?.[root]?.[`${ancestry} ${revisions}`];
      return merges === undefined
        ? { failure: `unknown revision ${revisions} in ${root}` }
        : { merges: [...merges] };
    },
    listCommitHistory(root, revisions, ancestry) {
      const key = ancestry === 'all' ? `all ${revisions}` : revisions;
      const commits = options.commitHistory?.[root]?.[key];
      return commits === undefined
        ? { failure: `unknown revision ${revisions} in ${root}` }
        : {
            // Without its changes, as git lists a commit.
            commits: commits.map(({ hash, parents, committedAt, message }) => ({
              hash,
              parents,
              committedAt,
              message,
            })),
          };
    },
    listCommits(root, base, head): PuniGitCommitsResult {
      if (failure !== undefined) return { failure };
      const listed = options.commits?.[root]?.[`${base}..${head}`];
      return listed === undefined ? { unknown: head } : { commits: [...listed] };
    },
    listStagedFiles(root): PuniGitListing {
      if (failure !== undefined) return { failure };
      const held = index.indexAt(root);
      if (held !== undefined) return { files: index.staged(root, held) };
      const files = Object.keys(staged)
        .filter((path) => path.startsWith(`${root}/`))
        .map((path) => path.slice(root.length + 1))
        .sort();
      return { files };
    },
    readStagedText(root, path): PuniGitText {
      const absolute = posix.join(root, path);
      const held = index.indexAt(root);
      const text = held === undefined ? staged[absolute] : undefined;
      if (text !== undefined) return { text };
      const plain = isUntracked(absolute) ? undefined : fileSystem.nodes.get(absolute);
      const node = held === undefined ? plain : held.get(path);
      if (typeof node === 'string') return { text: node };
      if (node !== undefined && 'symlink' in node) return { text: node.symlink };
      return { failure: `${path} is not in the index of ${root}` };
    },
    listIndexEntries(root): PuniGitIndexEntriesResult {
      if (failure !== undefined) return { failure };
      const held = index.indexAt(root);
      if (held !== undefined) return { entries: index.entries(held) };
      const entries: PuniGitIndexEntry[] = [];
      for (const [path, node] of fileSystem.nodes) {
        if (!path.startsWith(`${root}/`)) continue;
        if (isBelowGitlink(path) || isUntracked(path)) continue;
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
      const held = index.indexAt(root);
      if (held !== undefined) return { files: index.visible(root, held) };
      const files = plainFiles(root);
      // As git lists them: the files it does not track first, then the index's.
      const isTracked = (path: string) => !isUntracked(posix.join(root, path));
      const [others, cached] = [files.filter((path) => !isTracked(path)), files.filter(isTracked)];
      return { files: [...others.sort(), ...cached.sort()] };
    },
  };
}
