import { posix } from 'node:path';
import {
  type PuniGitChangeResult,
  type PuniGitIndexEntry,
  type PuniGitNewCommit,
  type PuniRunPublication,
  withRunTrailer,
} from '@puni-monorepo/shared-ports';
import type { PuniMemoryFileSystem } from './memory-file-system';
import {
  type createMemoryHistory,
  isWithin,
  type PuniMemoryCommittedNode,
  type PuniMemoryFiles,
  sameNode,
} from './memory-git-history';

const byPath = (left: string, right: string): number => (left < right ? -1 : 1);

const isNormalised = (path: string): boolean =>
  path.split('/').every((segment) => !['', '.', '..'].includes(segment));

export function createMemoryIndex(
  fileSystem: PuniMemoryFileSystem,
  history: ReturnType<typeof createMemoryHistory>,
) {
  const treeOf = (root: string): PuniMemoryFiles => {
    const files: PuniMemoryFiles = new Map();
    for (const [path, node] of fileSystem.nodes) {
      if (!path.startsWith(`${root}/`)) continue;
      if (typeof node !== 'object' || !('directory' in node)) {
        files.set(path.slice(root.length + 1), node);
      }
    }
    return files;
  };
  const headFiles = (root: string): ReadonlyMap<string, PuniMemoryCommittedNode> =>
    history.commitOf(history.headOf(root))?.files ?? new Map();
  const place = (root: string, path: string, node: PuniMemoryCommittedNode | undefined) => {
    const absolute = posix.join(root, path);
    if (node === undefined) fileSystem.nodes.delete(absolute);
    else fileSystem.nodes.set(absolute, node);
  };
  return {
    indexAt: (root: string): PuniMemoryFiles | undefined => history.worktreeAt(root)?.index,
    entries(index: PuniMemoryFiles): PuniGitIndexEntry[] {
      return [...index.keys()].sort(byPath).map((path) => {
        const node = index.get(path);
        return typeof node === 'object'
          ? { path, kind: 'symlink', target: node.symlink }
          : { path, kind: 'file' };
      });
    },
    visible(root: string, index: PuniMemoryFiles): string[] {
      const others = [...treeOf(root).keys()].filter((path) => !index.has(path));
      return [...others.sort(byPath), ...[...index.keys()].sort(byPath)];
    },
    staged(root: string, index: PuniMemoryFiles): string[] {
      const head = headFiles(root);
      return [...index]
        .filter(([path, node]) => !sameNode(head.get(path), node))
        .map(([p]) => p)
        .sort(byPath);
    },
    changed(root: string, index: PuniMemoryFiles, given: readonly string[]): string[] {
      const head = headFiles(root);
      const tree = treeOf(root);
      const tracked = new Set(given);
      for (const path of new Set([...head.keys(), ...index.keys()])) {
        const isStaged = !sameNode(head.get(path), index.get(path));
        if (isStaged || (index.has(path) && !sameNode(index.get(path), tree.get(path)))) {
          tracked.add(path);
        }
      }
      const untracked = [...tree.keys()].filter((path) => !index.has(path));
      return [...[...tracked].sort(byPath), ...untracked.sort(byPath)];
    },
    /** Puts the file at `absolute`, or its absence, in its worktree's index, as `git add` does. */
    stage(absolute: string): void {
      const worktree = history.worktreeHolding(absolute);
      if (worktree?.index === undefined) {
        throw new Error(`${absolute} is in no worktree of a seeded repository, so in no index`);
      }
      const path = absolute.slice(worktree.path.length + 1);
      const node = treeOf(worktree.path).get(path);
      if (node === undefined) worktree.index.delete(path);
      else worktree.index.set(path, node);
    },
    commitPaths(
      root: string,
      paths: readonly string[],
      given: string,
      publication?: PuniRunPublication,
    ): PuniGitNewCommit {
      const message = publication === undefined ? given : withRunTrailer(given, publication.run);
      if (paths.length === 0) return { failure: 'no path to commit was given' };
      const odd = paths.find((path) => !isNormalised(path));
      if (odd !== undefined) return { failure: `${JSON.stringify(odd)} is not a normalised path` };
      const index = history.worktreeAt(root)?.index;
      const at = history.resolved(root, 'HEAD');
      if ('failure' in at) return at;
      if (index === undefined) return { failure: `${root} holds no index` };
      const tree = treeOf(root);
      const held = [...new Set([...index.keys(), ...tree.keys()])];
      const other = held.find(
        (path) => !paths.includes(path) && paths.some((spec) => isWithin(path, spec)),
      );
      if (other !== undefined) {
        return { failure: `committing the paths given would commit ${other} too` };
      }
      const missing = paths.find((path) => !held.includes(path));
      if (missing !== undefined) return { failure: `${missing} matches no file in ${root}` };
      const files = new Map(at.commit.files);
      for (const path of paths) {
        const node = tree.get(path);
        if (node === undefined) {
          index.delete(path);
          files.delete(path);
        } else {
          index.set(path, node);
          files.set(path, node);
        }
      }
      if (paths.every((path) => sameNode(files.get(path), at.commit.files.get(path)))) {
        return { failure: `nothing of ${paths.join(', ')} changed in ${root}` };
      }
      const hash = history.commit(at.hash, files, message);
      history.moveHead(root, hash);
      return { commit: hash };
    },
    fastForward(root: string, branch: string, commit: string): PuniGitChangeResult {
      const at = history.resolved(root, commit);
      if ('failure' in at) return at;
      const worktree = history.worktreeAt(root);
      if (worktree?.branch !== branch || worktree.detached !== undefined) {
        return { failure: `the branch ${branch} is not checked out there` };
      }
      const head = history.headOf(root);
      if (head !== undefined && history.reaches(head, at.hash)) return { changed: true };
      if (head !== undefined && !history.reaches(at.hash, head)) {
        return { failure: `${commit} is not a fast-forward of ${branch}` };
      }
      const index = worktree.index ?? new Map<string, PuniMemoryCommittedNode>();
      const [before, tree] = [headFiles(root), treeOf(root)];
      const moved = [...new Set([...before.keys(), ...at.commit.files.keys()])].filter(
        (path) => !sameNode(before.get(path), at.commit.files.get(path)),
      );
      const kept = moved.find(
        (path) =>
          !sameNode(before.get(path), index.get(path)) ||
          (index.has(path) ? !sameNode(index.get(path), tree.get(path)) : tree.has(path)),
      );
      if (kept !== undefined) {
        return { failure: `a fast-forward of ${branch} would overwrite the change to ${kept}` };
      }
      for (const path of moved) {
        const node = at.commit.files.get(path);
        place(root, path, node);
        if (node === undefined) index.delete(path);
        else index.set(path, node);
      }
      history.open(root).branches.set(branch, at.hash);
      return { changed: true };
    },
  };
}
