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

export interface PuniMemoryCommit {
  readonly parents: readonly string[];
  readonly files: ReadonlyMap<string, PuniMemoryCommittedNode>;
}

interface MemoryWorktree {
  readonly path: string;
  readonly branch?: string;
  detached?: string;
}

interface MemoryRepository {
  readonly worktrees: MemoryWorktree[];
  /** Each branch's tip, unknown where the repository holds no commit. */
  readonly branches: Map<string, string | undefined>;
  readonly remotes: ReadonlyMap<string, readonly string[]>;
}

const sha1 = (text: string): string => createHash('sha1').update(text).digest('hex');

/** The hash git gives a blob of `text`. */
export const blobHash = (text: string): string =>
  sha1(`blob ${String(Buffer.byteLength(text))}\0${text}`);

export const sameNode = (
  left: PuniMemoryCommittedNode | undefined,
  right: PuniMemoryCommittedNode | undefined,
): boolean => JSON.stringify(left) === JSON.stringify(right);

const isWithin = (path: string, spec: string): boolean =>
  path === spec || path.startsWith(`${spec}/`);

/** Commits are shared by every repository, as if each fetch had brought every object. */
export function createMemoryHistory(
  fileSystem: PuniMemoryFileSystem,
  seeds: Readonly<Record<string, PuniMemoryRepository>> = {},
) {
  const commits = new Map<string, PuniMemoryCommit>();
  const repositories = new Map<string, MemoryRepository>();
  let made = 0;
  const create = (root: string, seed: PuniMemoryRepository = {}): MemoryRepository => {
    const created: MemoryRepository = {
      worktrees: seed.bare === true ? [] : [{ path: root, branch: 'main' }],
      branches: new Map([['main', undefined]]),
      remotes: new Map(Object.entries(seed.remotes ?? {})),
    };
    repositories.set(root, created);
    return created;
  };
  for (const [root, seed] of Object.entries(seeds)) {
    const repository = create(root, seed);
    if (seed.committed === undefined) continue;
    const files = new Map<string, PuniMemoryCommittedNode>();
    for (const [path, node] of Object.entries(seed.committed).sort()) {
      if (typeof node === 'object' && 'directory' in node) continue;
      files.set(path, node);
      const placed = posix.join(root, path);
      if (seed.bare !== true && !fileSystem.nodes.has(placed)) fileSystem.nodes.set(placed, node);
    }
    const hash = sha1(`puni memory seed\0${JSON.stringify([...files])}`);
    commits.set(hash, { parents: [], files });
    repository.branches.set('main', hash);
  }
  const open = (root: string): MemoryRepository => {
    const held = repositories.get(root);
    if (held !== undefined) return held;
    for (const repository of repositories.values()) {
      if (repository.worktrees.some((worktree) => worktree.path === root)) return repository;
    }
    return create(root);
  };
  const worktreeAt = (root: string): MemoryWorktree | undefined =>
    open(root).worktrees.find((worktree) => worktree.path === root);
  const headOf = (root: string): string | undefined => {
    const worktree = worktreeAt(root);
    if (worktree?.detached !== undefined) return worktree.detached;
    return worktree?.branch === undefined ? undefined : open(root).branches.get(worktree.branch);
  };
  const resolve = (root: string, revision: string): string | undefined => {
    if (revision === 'HEAD') return headOf(root);
    const branch = open(root).branches.get(revision.replace(/^refs\/heads\//u, ''));
    if (branch !== undefined) return branch;
    if (!/^[0-9a-f]{7,40}$/u.test(revision)) return undefined;
    const found = [...commits.keys()].filter((hash) => hash.startsWith(revision));
    return found.length === 1 ? found[0] : undefined;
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
  const writeFiles = (
    root: string,
    from: PuniMemoryCommit | undefined,
    to: PuniMemoryCommit,
  ): void => {
    for (const path of from?.files.keys() ?? []) {
      if (!to.files.has(path)) fileSystem.nodes.delete(posix.join(root, path));
    }
    for (const [path, node] of to.files) fileSystem.nodes.set(posix.join(root, path), node);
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

  const commitOf = (hash: string | undefined): PuniMemoryCommit | undefined =>
    hash === undefined ? undefined : commits.get(hash);
  const commit = (
    parent: string,
    files: ReadonlyMap<string, PuniMemoryCommittedNode>,
    message: string,
  ): string => {
    made += 1;
    const hash = sha1(JSON.stringify([made, parent, message, [...files]]));
    commits.set(hash, { parents: [parent], files });
    return hash;
  };
  return {
    open,
    worktreeAt,
    headOf,
    resolve,
    resolved,
    reaches,
    remoteOf,
    writeFiles,
    listFiles,
    commitOf,
    commit,
  };
}
