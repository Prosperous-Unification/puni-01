import { existsSync, readFileSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { runAwaited } from './bun-process-runner.repository';

/** The lockfiles that pin a checkout's installed packages, in the order they are looked for. */
const lockfiles = ['bun.lock', 'bun.lockb'];

/** How long an install may take before it is stopped. */
const installTimeMs = 10 * 60 * 1000;

/** The text of the first lockfile `directory` has, or none. */
function lockOf(directory: string): string | undefined {
  const found = lockfiles.map((name) => join(directory, name)).find((path) => existsSync(path));
  return found === undefined ? undefined : readFileSync(found, 'latin1');
}

/**
 * Gives the worktree `directory` the installed packages of the checkout `root`, so its tests and
 * gate can run. A worktree has no `node_modules` of its own. When it pins the same packages as
 * `root`, by an equal lockfile, it shares `root`'s `node_modules` through a link; when its
 * lockfile differs, `bun install --frozen-lockfile` installs them. A checkout with no
 * `node_modules` or no lockfile is left as it is. A failed install is an error that names it.
 */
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
  if (own === lockOf(root)) {
    symlinkSync(installed, target, 'dir');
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
