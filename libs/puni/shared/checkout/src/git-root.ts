import { dirname, isAbsolute, join, resolve } from 'node:path';
import type { PuniFileSystem } from './contract';

const linkLimit = 40;

/** `path` with every link resolved, a missing tail kept as named; `undefined` when its links loop. */
export function realPathOf(
  fileSystem: Pick<PuniFileSystem, 'stat' | 'readLink'>,
  path: string,
): string | undefined {
  const pending = resolve(path)
    .split('/')
    .filter((segment) => segment !== '');
  let real = '/';
  for (let hops = 0; pending.length > 0;) {
    const next = join(real, pending.shift() ?? '');
    if (fileSystem.stat(next, 'no-follow') !== 'symlink') {
      real = next;
      continue;
    }
    if (++hops > linkLimit) return undefined;
    const target = fileSystem.readLink(next);
    pending.unshift(...target.split('/').filter((segment) => segment !== ''));
    if (isAbsolute(target)) real = '/';
  }
  return real;
}

/** The nearest directory holding `.git`, so a checkout nested in another is its own root. */
export function gitRootOf(
  fileSystem: Pick<PuniFileSystem, 'stat' | 'readLink'>,
  cwd: string,
): string | undefined {
  let directory = realPathOf(fileSystem, cwd);
  while (directory !== undefined) {
    if (fileSystem.stat(join(directory, '.git'), 'no-follow') !== 'absent') return directory;
    const parent = dirname(directory);
    directory = parent === directory ? undefined : parent;
  }
  return undefined;
}
