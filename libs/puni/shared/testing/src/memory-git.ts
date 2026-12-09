import { posix } from 'node:path';
import { digestDestination } from '@puni-monorepo/shared-adapters';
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
import type { PuniMemoryFileSystem } from './memory-file-system';
import {
  blobHash,
  createMemoryHistory,
  type PuniMemoryCommittedNode,
  type PuniMemoryRepository,
  sameNode,
} from './memory-git-history';

export type PuniMemoryStagedTexts = Readonly<Record<string, string>>;

export interface PuniMemoryGitOptions {
  readonly gitFailure?: string;
  readonly staged?: PuniMemoryStagedTexts;
  readonly gitlinks?: readonly string[];
  readonly heads?: Readonly<Record<string, string>>;
  readonly changed?: Readonly<Record<string, readonly string[]>>;
  readonly unmerged?: readonly string[];
  readonly merges?: Readonly<Record<string, Readonly<Record<string, readonly PuniGitMerge[]>>>>;
  readonly commits?: Readonly<Record<string, Readonly<Record<string, readonly PuniGitCommit[]>>>>;
  readonly repositories?: Readonly<Record<string, PuniMemoryRepository>>;
  /** Absolute paths of files the tree holds that are not in the index. */
  readonly untracked?: readonly string[];
}

const isNormalised = (path: string): boolean =>
  path.split('/').every((segment) => !['', '.', '..'].includes(segment));

/** A root `repositories` does not seed holds no commit, so reading or making one there fails. */
export function createMemoryGit(
  fileSystem: PuniMemoryFileSystem,
  options: PuniMemoryGitOptions = {},
): PuniGit {
  const { gitFailure: failure, staged = {}, heads = {} } = options;
  const gitlinks = options.gitlinks ?? [];
  const isBelowGitlink = (path: string): boolean =>
    gitlinks.some((link) => path === link || path.startsWith(`${link}/`));
  const isUntracked = (path: string): boolean => options.untracked?.includes(path) ?? false;
  const history = createMemoryHistory(fileSystem, options.repositories);
  const { open, worktreeAt, headOf, resolve, resolved, reaches, remoteOf, writeFiles, listFiles } =
    history;
  const changedIn = (root: string): readonly string[] => {
    const given = options.changed?.[root] ?? [];
    const head = headOf(root);
    const files = history.commitOf(head)?.files;
    if (files === undefined) return given;
    const changed = new Set(given);
    for (const [path, node] of files) {
      const now = fileSystem.nodes.get(posix.join(root, path));
      if (typeof now === 'object' && 'directory' in now) changed.add(path);
      else if (!sameNode(now, node)) changed.add(path);
    }
    for (const [path, node] of fileSystem.nodes) {
      if (!path.startsWith(`${root}/`) || isBelowGitlink(path)) continue;
      const relative = path.slice(root.length + 1);
      if (!(typeof node === 'object' && 'directory' in node) && !files.has(relative)) {
        changed.add(relative);
      }
    }
    return [...changed].sort();
  };
  const isUnmerged = (root: string, branch: string): boolean => {
    if (options.unmerged?.includes(branch) === true) return true;
    const tip = open(root).branches.get(branch);
    const head = headOf(root);
    return tip !== undefined && head !== undefined && !reaches(head, tip);
  };
  return {
    readFullHead(root): PuniGitText {
      const head = headOf(root);
      return head === undefined ? { failure: `${root} has no commit` } : { text: head };
    },
    readHeadCommit(root): PuniGitText {
      const head = heads[root] ?? headOf(root)?.slice(0, 7);
      return head === undefined ? { failure: `${root} has no commit` } : { text: head };
    },
    listCommittedFiles(root, commit): PuniGitListing {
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
      const at = resolved(root, commit);
      if ('failure' in at) return at;
      const node = at.commit.files.get(path);
      if (typeof node === 'string') return { text: node };
      if (node !== undefined) return { irregular: true };
      const isTree = [...at.commit.files.keys()].some((held) => held.startsWith(`${path}/`));
      return isTree ? { irregular: true } : { absent: true };
    },
    listCommitPaths(root, fullHash) {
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
      return { pushed: true };
    },
    fastForward(root, branch, commit): PuniGitChangeResult {
      const at = resolved(root, commit);
      if ('failure' in at) return at;
      const worktree = worktreeAt(root);
      if (worktree?.branch !== branch || worktree.detached !== undefined) {
        return { failure: `the branch ${branch} is not checked out there` };
      }
      const head = headOf(root);
      if (head !== undefined && reaches(head, at.hash)) return { changed: true };
      if (head !== undefined && !reaches(at.hash, head)) {
        return { failure: `${commit} is not a fast-forward of ${branch}` };
      }
      writeFiles(root, history.commitOf(head), at.commit);
      open(root).branches.set(branch, at.hash);
      return { changed: true };
    },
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
    commitPaths(root, paths, message) {
      if (paths.length === 0) return { failure: 'no path to commit was given' };
      const odd = paths.find((path) => !isNormalised(path));
      if (odd !== undefined) return { failure: `${JSON.stringify(odd)} is not a normalised path` };
      const below = [...fileSystem.nodes.keys()].find((path) =>
        paths.some((spec) => path.startsWith(`${posix.join(root, spec)}/`)),
      );
      if (below !== undefined) {
        return {
          failure: `committing the paths given would commit ${below.slice(root.length + 1)} too`,
        };
      }
      const at = resolved(root, 'HEAD');
      if ('failure' in at) return at;
      const files = new Map(at.commit.files);
      for (const path of paths) {
        const node = fileSystem.nodes.get(posix.join(root, path));
        if (node === undefined && !files.has(path)) {
          return { failure: `${path} matches no file in ${root}` };
        }
        if (node === undefined || (typeof node === 'object' && 'directory' in node)) {
          files.delete(path);
        } else files.set(path, node);
      }
      if (paths.every((path) => sameNode(files.get(path), at.commit.files.get(path)))) {
        return { failure: `nothing of ${paths.join(', ')} changed in ${root}` };
      }
      const hash = history.commit(at.hash, files, message);
      const worktree = worktreeAt(root);
      if (worktree?.detached !== undefined) worktree.detached = hash;
      else if (worktree?.branch !== undefined) open(root).branches.set(worktree.branch, hash);
      return { commit: hash };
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
      repository.worktrees.push({ path, branch });
      repository.branches.set(branch, tip);
      fileSystem.makeDirectory(path);
      const commit = history.commitOf(tip);
      if (commit !== undefined) writeFiles(path, undefined, commit);
      return { changed: true };
    },
    addDetachedWorktree(root, path, commit): PuniGitChangeResult {
      const at = resolved(root, commit);
      if ('failure' in at) return at;
      const isEmpty =
        fileSystem.stat(path, 'follow') === 'directory' && fileSystem.list(path).length === 0;
      if (fileSystem.exists(path) && !isEmpty) return { failure: `${path} already exists` };
      open(root).worktrees.push({ path, detached: at.hash });
      fileSystem.makeDirectory(path);
      writeFiles(path, undefined, at.commit);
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
    listCommits(root, base, head): PuniGitCommitsResult {
      if (failure !== undefined) return { failure };
      const listed = options.commits?.[root]?.[`${base}..${head}`];
      return listed === undefined ? { unknown: head } : { commits: [...listed] };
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
      const absolute = posix.join(root, path);
      const text = staged[absolute];
      if (text !== undefined) return { text };
      const node = isUntracked(absolute) ? undefined : fileSystem.nodes.get(absolute);
      if (typeof node === 'string') return { text: node };
      if (node !== undefined && 'symlink' in node) return { text: node.symlink };
      return { failure: `${path} is not in the index of ${root}` };
    },
    listIndexEntries(root): PuniGitIndexEntriesResult {
      if (failure !== undefined) return { failure };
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
      const files = [...fileSystem.nodes]
        .filter(
          ([path, node]) =>
            path.startsWith(`${root}/`) &&
            !isBelowGitlink(path) &&
            !(typeof node === 'object' && 'directory' in node),
        )
        .map(([path]) => path)
        .concat(gitlinks.filter((link) => link.startsWith(`${root}/`)))
        .map((path) => path.slice(root.length + 1));
      // As git lists them: the files it does not track first, then the index's.
      const isTracked = (path: string) => !isUntracked(posix.join(root, path));
      const [others, cached] = [files.filter((path) => !isTracked(path)), files.filter(isTracked)];
      return { files: [...others.sort(), ...cached.sort()] };
    },
  };
}
