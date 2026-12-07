import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import type { PuniFileSystem } from './contract';

/**
 * The checkouts whose neighbours may be the peers of the one at `root`, first to last: the checkout
 * a run opened this worktree from, named by the file `puni-opened-from` in the worktree's own git
 * directory; `root` itself; and the main checkout, when `root` is a linked git worktree of one.
 * `root` alone when it is not a linked worktree.
 */
export function peerOrigins(
  fileSystem: Pick<PuniFileSystem, 'stat' | 'readText'>,
  root: string,
): readonly string[] {
  const link = join(root, '.git');
  if (fileSystem.stat(link, 'no-follow') !== 'file') return [root];
  const named = /^gitdir: (.+)$/mu.exec(fileSystem.readText(link))?.[1];
  if (named === undefined) return [root];
  const gitDirectory = resolve(root, named);
  const read = (name: string): string | undefined => {
    const path = join(gitDirectory, name);
    return fileSystem.stat(path, 'no-follow') === 'file'
      ? fileSystem.readText(path).trim()
      : undefined;
  };
  const openedFrom = read('puni-opened-from');
  const common = read('commondir');
  const main = common === undefined ? undefined : resolve(gitDirectory, common);
  return [
    ...(openedFrom !== undefined && isAbsolute(openedFrom) ? [openedFrom] : []),
    root,
    ...(main !== undefined && basename(main) === '.git' ? [dirname(main)] : []),
  ];
}
