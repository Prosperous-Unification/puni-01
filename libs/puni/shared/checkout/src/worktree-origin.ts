import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import type { PuniFileSystem } from './contract';

type PuniFileReading = Pick<PuniFileSystem, 'stat' | 'readText'>;

/** The git directory a linked worktree's or a submodule's `.git` file names; `undefined` where `.git` is no file. */
function namedGitDirectory(fileSystem: PuniFileReading, root: string): string | undefined {
  const link = join(root, '.git');
  if (fileSystem.stat(link, 'no-follow') !== 'file') return undefined;
  const named = /^gitdir: (.+)$/mu.exec(fileSystem.readText(link))?.[1];
  return named === undefined ? undefined : resolve(root, named);
}

function readNote(
  fileSystem: PuniFileReading,
  gitDirectory: string,
  name: string,
): string | undefined {
  const path = join(gitDirectory, name);
  return fileSystem.stat(path, 'no-follow') === 'file'
    ? fileSystem.readText(path).trim()
    : undefined;
}

/** Where git keeps what every worktree of the repository shares, such as `info/exclude`. */
export function sharedGitDirectory(fileSystem: PuniFileReading, root: string): string {
  const own = namedGitDirectory(fileSystem, root) ?? join(root, '.git');
  const common = readNote(fileSystem, own, 'commondir');
  return common === undefined ? own : resolve(own, common);
}

/**
 * The checkouts beside which `root`'s other repository may stand, the first to be looked at first.
 * A run names the checkout it opened a worktree from in the file `puni-opened-from` in the
 * worktree's git directory; a submodule, which shares no git directory, has only itself.
 */
export function peerOrigins(fileSystem: PuniFileReading, root: string): readonly string[] {
  const gitDirectory = namedGitDirectory(fileSystem, root);
  if (gitDirectory === undefined) return [root];
  const openedFrom = readNote(fileSystem, gitDirectory, 'puni-opened-from');
  const common = readNote(fileSystem, gitDirectory, 'commondir');
  const main = common === undefined ? undefined : resolve(gitDirectory, common);
  return [
    ...(openedFrom !== undefined && isAbsolute(openedFrom) ? [openedFrom] : []),
    root,
    ...(main !== undefined && basename(main) === '.git' ? [dirname(main)] : []),
  ];
}
