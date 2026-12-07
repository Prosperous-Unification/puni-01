import { existsSync, lstatSync, readFileSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { runAwaited } from './bun-process-runner.repository';

const lockfiles = ['bun.lock', 'bun.lockb'];

const installTimeMs = 10 * 60 * 1000;

function lockOf(directory: string): string | undefined {
  const found = lockfiles.map((name) => join(directory, name)).find((path) => existsSync(path));
  return found === undefined ? undefined : readFileSync(found, 'latin1');
}

function isLink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}

/** Links `root`'s `node_modules` itself, so no link names one a closed worktree takes away. */
export async function prepareDependencies(
  root: string,
  directory: string,
  environment: Readonly<Record<string, string | undefined>>,
): Promise<void> {
  const installed = join(root, 'node_modules');
  const target = join(directory, 'node_modules');
  if (!existsSync(installed) || existsSync(target)) return;
  const own = lockOf(directory);
  if (own === undefined) return;
  if (isLink(target)) rmSync(target);
  if (own === lockOf(root)) {
    symlinkSync(realpathSync(installed), target, 'dir');
    return;
  }
  const run = await runAwaited(['bun', 'install', '--frozen-lockfile'], {
    cwd: directory,
    env: environment,
    timeoutMs: installTimeMs,
  });
  if (run === 'unstarted') throw new Error(`bun is missing, so ${directory} gets no packages`);
  if (run.code !== 0) {
    throw new Error(
      `bun install failed in ${directory}: ${run.stderr.trim() || run.stdout.trim()}`,
    );
  }
}
