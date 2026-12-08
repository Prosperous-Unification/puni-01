import { rejects } from 'node:assert/strict';
import { afterEach, describe, expect, test } from 'bun:test';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { prepareDependencies } from './worktree-dependencies.repository';

const made: string[] = [];
afterEach(() => {
  for (const path of made.splice(0)) rmSync(path, { recursive: true, force: true });
});

/** A checkout with installed packages and a lockfile, and a worktree beside it holding `lock`. */
function checkoutAndWorktree(lock: string) {
  const scratch = mkdtempSync(join(tmpdir(), 'puni-deps-'));
  made.push(scratch);
  const root = join(scratch, 'root');
  const worktree = join(scratch, 'worktree');
  mkdirSync(join(root, 'node_modules', 'tea'), { recursive: true });
  writeFileSync(join(root, 'node_modules', 'tea', 'index.js'), 'export default 1;\n');
  writeFileSync(join(root, 'bun.lock'), 'pinned\n');
  mkdirSync(worktree);
  writeFileSync(join(worktree, 'bun.lock'), lock);
  return { scratch, root, worktree };
}

/** A `bun` on PATH that only notes where and how it was run. */
function fakeBun(scratch: string) {
  const bin = join(scratch, 'bin');
  mkdirSync(bin);
  const note = join(scratch, 'bun-ran');
  writeFileSync(join(bin, 'bun'), `#!/bin/sh\necho "$PWD $*" > ${note}\n`);
  chmodSync(join(bin, 'bun'), 0o755);
  return { env: { PATH: `${bin}:${process.env['PATH'] ?? ''}` }, note };
}

describe('[p20] the packages of a worktree', () => {
  test('a worktree pinned like its checkout shares the checkout installed packages', async () => {
    const { scratch, root, worktree } = checkoutAndWorktree('pinned\n');
    const bun = fakeBun(scratch);
    await prepareDependencies(root, worktree, bun.env);
    expect(lstatSync(join(worktree, 'node_modules')).isSymbolicLink()).toBe(true);
    expect(realpathSync(join(worktree, 'node_modules', 'tea', 'index.js'))).toBe(
      realpathSync(join(root, 'node_modules', 'tea', 'index.js')),
    );
    expect(existsSync(bun.note)).toBe(false);
  });

  test('a checkout whose packages are a link gives the worktree a link to the packages themselves', async () => {
    const { scratch, root, worktree } = checkoutAndWorktree('pinned\n');
    const packages = join(scratch, 'packages');
    renameSync(join(root, 'node_modules'), packages);
    symlinkSync(packages, join(root, 'node_modules'), 'dir');
    await prepareDependencies(root, worktree, fakeBun(scratch).env);
    expect(readlinkSync(join(worktree, 'node_modules'))).toBe(realpathSync(packages));
  });

  test('a worktree whose link names packages that are gone gets a new link', async () => {
    const { scratch, root, worktree } = checkoutAndWorktree('pinned\n');
    symlinkSync(join(scratch, 'closed-worktree', 'node_modules'), join(worktree, 'node_modules'));
    await prepareDependencies(root, worktree, fakeBun(scratch).env);
    expect(realpathSync(join(worktree, 'node_modules', 'tea', 'index.js'))).toBe(
      realpathSync(join(root, 'node_modules', 'tea', 'index.js')),
    );
  });

  test('a worktree whose lockfile differs installs its own, frozen', async () => {
    const { scratch, root, worktree } = checkoutAndWorktree('changed\n');
    const bun = fakeBun(scratch);
    await prepareDependencies(root, worktree, bun.env);
    expect(readFileSync(bun.note, 'utf8')).toBe(
      `${realpathSync(worktree)} install --frozen-lockfile\n`,
    );
    expect(existsSync(join(worktree, 'node_modules'))).toBe(false);
  });

  test('a checkout with no installed packages leaves the worktree as it is', async () => {
    const { scratch, root, worktree } = checkoutAndWorktree('pinned\n');
    rmSync(join(root, 'node_modules'), { recursive: true });
    const bun = fakeBun(scratch);
    await prepareDependencies(root, worktree, bun.env);
    expect(existsSync(join(worktree, 'node_modules'))).toBe(false);
    expect(existsSync(bun.note)).toBe(false);
  });

  test('a failed install is an error that names the worktree', async () => {
    const { scratch, root, worktree } = checkoutAndWorktree('changed\n');
    const bin = join(scratch, 'bin');
    mkdirSync(bin);
    writeFileSync(join(bin, 'bun'), '#!/bin/sh\necho "lockfile is stale" >&2\nexit 1\n');
    chmodSync(join(bin, 'bun'), 0o755);
    await rejects(
      prepareDependencies(root, worktree, { PATH: `${bin}:${process.env['PATH'] ?? ''}` }),
      {
        message: `bun install failed in ${worktree}: lockfile is stale`,
      },
    );
  });
});
