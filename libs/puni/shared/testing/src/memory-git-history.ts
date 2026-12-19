import { createHash } from 'node:crypto';
import { posix } from 'node:path';
import type { PuniOrFailure } from '@puni-monorepo/shared-failures';
import type { PuniMemoryFileSystem, PuniMemoryTree } from './memory-file-system';

export interface PuniMemoryRepository {
  /** One commit on `main`, hashed by its files alone; written where a worktree holds nothing. */
  readonly committed?: PuniMemoryTree;
  /** Each remote's URLs; a URL that is a held repository's root is fetched from and pushed to. */
  readonly remotes?: Readonly<Record<string, readonly string[]>>;
  readonly bare?: boolean;
}

export type PuniMemoryCommittedNode = string | { readonly symlink: string };

export type PuniMemoryFiles = Map<string, PuniMemoryCommittedNode>;

export interface PuniMemoryCommit {
  readonly parents: readonly string[];
  readonly files: ReadonlyMap<string, PuniMemoryCommittedNode>;
  /** As it was committed, trailers included; a seeded commit has none. */
  readonly message?: string;
}

export interface PuniMemoryWorktree {
  readonly path: string;
  readonly branch?: string;
  detached?: string;
  /** A seeded repository's worktrees alone have one; another's index is the tree itself. */
  readonly index?: PuniMemoryFiles;
}

interface MemoryRepository {
  readonly isSeeded: boolean;
  readonly worktrees: PuniMemoryWorktree[];
  /** Each branch's tip, unknown where the repository holds no commit. */
  readonly branches: Map<string, string | undefined>;
  /** By `remote/branch`, moved by a push as git moves them. */
  readonly tracking: Map<string, string>;
  readonly remotes: ReadonlyMap<string, readonly string[]>;
}

const sha1 = (text: string): string => createHash('sha1').update(text).digest('hex');

export const blobHash = (text: string): string =>
  sha1(`blob ${String(Buffer.byteLength(text))}\0${text}`);

export const sameNode = (
  left: PuniMemoryCommittedNode | undefined,
  right: PuniMemoryCommittedNode | undefined,
): boolean => JSON.stringify(left) === JSON.stringify(right);

export const isWithin = (path: string, spec: string): boolean =>
  path === spec || path.startsWith(`${spec}/`);

/** Commits are shared by every repository, as if each fetch had brought every object. */
export function createMemoryHistory(
  fileSystem: PuniMemoryFileSystem,
  seeds: Readonly<Record<string, PuniMemoryRepository>> = {},
) {
  const commits = new Map<string, PuniMemoryCommit>();
  const repositories = new Map<string, MemoryRepository>();
  let made = 0;
  const create = (root: string, seed?: PuniMemoryRepository): MemoryRepository => {
    const worktree = { path: root, branch: 'main', ...(seed ? { index: new Map() } : {}) };
    const created: MemoryRepository = {
      isSeeded: seed !== undefined,
      worktrees: seed?.bare === true ? [] : [worktree],
      branches: new Map([['main', undefined]]),
      tracking: new Map(),
      remotes: new Map(Object.entries(seed?.remotes ?? {})),
    };
    repositories.set(root, created);
    return created;
  };
  const checkOut = (
    worktree: PuniMemoryWorktree,
    files: ReadonlyMap<string, PuniMemoryCommittedNode>,
  ) => {
    for (const [path, node] of files) {
      worktree.index?.set(path, node);
      const placed = posix.join(worktree.path, path);
      if (!fileSystem.nodes.has(placed)) fileSystem.nodes.set(placed, node);
    }
  };
  for (const [root, seed] of Object.entries(seeds)) {
    const repository = create(root, seed);
    if (seed.committed === undefined) continue;
    const files: PuniMemoryFiles = new Map();
    for (const [path, node] of Object.entries(seed.committed).sort()) {
      if (typeof node !== 'object' || !('directory' in node)) files.set(path, node);
    }
    const hash = sha1(`puni memory seed\0${JSON.stringify([...files])}`);
    commits.set(hash, { parents: [], files });
    repository.branches.set('main', hash);
    for (const worktree of repository.worktrees) checkOut(worktree, files);
  }
  for (const repository of repositories.values()) {
    for (const [remote, [url = ''] = []] of repository.remotes) {
      for (const [branch, tip] of repositories.get(url)?.branches ?? []) {
        if (tip !== undefined) repository.tracking.set(`${remote}/${branch}`, tip);
      }
    }
  }
  const open = (root: string): MemoryRepository => {
    const held = repositories.get(root);
    if (held !== undefined) return held;
    for (const repository of repositories.values()) {
      if (repository.worktrees.some((worktree) => worktree.path === root)) return repository;
    }
    return create(root);
  };
  const worktreeAt = (root: string): PuniMemoryWorktree | undefined =>
    open(root).worktrees.find((worktree) => worktree.path === root);
  const headOf = (root: string): string | undefined => {
    const worktree = worktreeAt(root);
    if (worktree?.detached !== undefined) return worktree.detached;
    return worktree?.branch === undefined ? undefined : open(root).branches.get(worktree.branch);
  };
  const resolveName = (root: string, name: string): string | undefined => {
    if (name === 'HEAD') return headOf(root);
    const repository = open(root);
    const branch = repository.branches.get(name.replace(/^refs\/heads\//u, ''));
    if (branch !== undefined) return branch;
    const tracked = repository.tracking.get(name.replace(/^refs\/remotes\//u, ''));
    if (tracked !== undefined) return tracked;
    if (!/^[0-9a-f]{7,40}$/u.test(name)) return undefined;
    const found = [...commits.keys()].filter((hash) => hash.startsWith(name));
    return found.length === 1 ? found[0] : undefined;
  };
  const resolve = (root: string, revision: string): string | undefined => {
    const [, name = '', steps = ''] = /^(.*?)((?:~\d*|\^)*)$/u.exec(revision) ?? [];
    let hash = resolveName(root, name);
    for (const [step = ''] of steps.matchAll(/~\d*|\^/gu)) {
      const count = step === '^' || step === '~' ? 1 : Number(step.slice(1));
      for (let back = 0; back < count; back += 1) {
        hash = hash === undefined ? undefined : commits.get(hash)?.parents[0];
      }
    }
    return hash;
  };
  const resolved = (
    root: string,
    revision: string,
  ): PuniOrFailure<{ readonly hash: string; readonly commit: PuniMemoryCommit }> => {
    const hash = resolve(root, revision);
    const commit = hash === undefined ? undefined : commits.get(hash);
    return hash === undefined || commit === undefined
      ? { failure: `${revision} names no commit in ${root}` }
      : { hash, commit };
  };
  const reaches = (descendant: string, ancestor: string): boolean => {
    const seen = new Set<string>();
    const queue = [descendant];
    for (let hash = queue.shift(); hash !== undefined; hash = queue.shift()) {
      if (hash === ancestor) return true;
      if (seen.has(hash)) continue;
      seen.add(hash);
      queue.push(...(commits.get(hash)?.parents ?? []));
    }
    return false;
  };
  const remoteOf = (
    root: string,
    remote: string,
  ): PuniOrFailure<{ readonly target: MemoryRepository }> => {
    const urls = open(root).remotes.get(remote);
    if (urls === undefined) return { failure: `${root} has no remote named ${remote}` };
    const target = repositories.get(urls[0] ?? '');
    return target === undefined
      ? { failure: `the remote ${remote} of ${root} is no repository the memory git holds` }
      : { target };
  };
  const commitOf = (hash: string | undefined): PuniMemoryCommit | undefined =>
    hash === undefined ? undefined : commits.get(hash);
  const commit = (parent: string, files: PuniMemoryFiles, message: string): string => {
    made += 1;
    const hash = sha1(JSON.stringify([made, parent, message, [...files]]));
    commits.set(hash, { parents: [parent], files, message });
    return hash;
  };
  const moveHead = (root: string, hash: string): void => {
    const worktree = worktreeAt(root);
    if (worktree?.detached !== undefined) worktree.detached = hash;
    else if (worktree?.branch !== undefined) open(root).branches.set(worktree.branch, hash);
  };
  const addWorktree = (root: string, worktree: PuniMemoryWorktree, tip: string | undefined) => {
    const repository = open(root);
    const added = repository.isSeeded ? { ...worktree, index: new Map() } : worktree;
    repository.worktrees.push(added);
    fileSystem.makeDirectory(worktree.path);
    const files = commitOf(tip)?.files;
    if (files !== undefined) checkOut(added, files);
  };
  const worktreeHolding = (absolute: string): PuniMemoryWorktree | undefined =>
    [...repositories.values()]
      .flatMap((repository) => repository.worktrees)
      .find((worktree) => worktree.index !== undefined && absolute.startsWith(`${worktree.path}/`));
  return {
    open,
    worktreeAt,
    worktreeHolding,
    headOf,
    resolve,
    resolved,
    reaches,
    remoteOf,
    commitOf,
    commit,
    moveHead,
    addWorktree,
    holdsCommits: (root: string) =>
      [...open(root).branches.values()].some((tip) => tip !== undefined),
  };
}
