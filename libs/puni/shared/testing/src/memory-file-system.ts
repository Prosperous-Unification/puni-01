import { dirname, posix } from 'node:path';
import type { PuniDirectoryEntry, PuniFileSystem, PuniPathKind } from '@puni-monorepo/shared-ports';
import { PuniMemoryFileFailed } from './failures';

type PuniMemoryNode = string | { readonly symlink: string } | { readonly directory: true };

export type PuniMemoryTree = Readonly<Record<string, PuniMemoryNode>>;

export interface PuniMemoryFileSystemOptions {
  readonly home?: string;
  readonly modified?: Readonly<Record<string, Date>>;
}

export type PuniMemoryFileSystem = PuniFileSystem & {
  readonly nodes: Map<string, PuniMemoryNode>;
  removeTree(path: string): void;
};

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
  options: PuniMemoryFileSystemOptions = {},
): PuniMemoryFileSystem {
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
