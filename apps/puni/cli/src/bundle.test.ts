import { beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  removeScratchDirectoriesAfterEach,
  runGit,
  writeRepositoryFile,
} from '@puni-monorepo/shared-testing';
import cliPackage from '../package.json' with { type: 'json' };

const scratchDirectories = removeScratchDirectoriesAfterEach();

/**
 * The file the `build` target writes: the app's own code in one file, its packages left to
 * `node_modules` (`--packages external`), because configurable-tree-traversal's ESM entry requires
 * its CommonJS file at run time. The `test` target depends on `build`, so under Nx this is the
 * bundle of the source under test; run alone, the test refuses a missing bundle.
 */
const bundle = new URL('../../../../dist/apps/puni/cli/puni.js', import.meta.url).pathname;
const entrypoint = new URL('./entrypoint.ts', import.meta.url).pathname;

function runPuni(args: readonly string[], cwd: string, program = bundle) {
  const child = Bun.spawnSync([process.execPath, program, ...args], {
    cwd,
    env: { ...process.env, CLAUDECODE: '0', AGENT: '0' },
  });
  return { code: child.exitCode, stdout: child.stdout.toString(), stderr: child.stderr.toString() };
}

describe('the built puni.js', () => {
  let parent = '';

  beforeEach(() => {
    if (!existsSync(bundle)) {
      throw new Error(`${bundle} is missing; run bunx nx run puni-cli:build`);
    }
    parent = scratchDirectories.createDirectory('puni-bundle-');
  });

  test('prints its version', () => {
    expect(runPuni(['--version'], parent)).toEqual({
      code: 0,
      stdout: `${cliPackage.version}\n`,
      stderr: '',
    });
  });

  test('prints the help of burokrat check as the source entrypoint does', () => {
    const run = runPuni(['burokrat', 'check', '--help'], parent);
    expect([run.code, run.stderr]).toEqual([0, '']);
    expect(run.stdout).toContain('--cross-project-links');
    expect(run).toEqual(runPuni(['burokrat', 'check', '--help'], parent, entrypoint));
  });

  test('creates a repository pair with repo init that both checks pass', () => {
    const state = join(parent, 'shop');
    mkdirSync(state);
    const init = runPuni(['burokrat', 'repo', 'init', '--name', 'shop', '--owner', 'acme'], state);
    expect([init.code, init.stderr]).toEqual([0, '']);
    runGit(state, ['init', '-q']);
    runGit(join(parent, 'shop-records'), ['init', '-q']);
    const seeded = ['AGENTS.md', 'README.md', '../shop-records/AGENTS.md'].map(
      (path) => readFileSync(join(state, path), 'utf8').split('\n')[1],
    );
    expect(seeded).toEqual([
      'puni-doc-type: agents',
      'puni-doc-type: readme',
      'puni-doc-type: agents',
    ]);
    expect(runPuni(['burokrat', 'check'], state)).toEqual({
      code: 0,
      stdout: 'ok: system-state, 34 rules, no findings.\n',
      stderr: '',
    });
    expect(runPuni(['burokrat', 'check', '--repo', 'system-records'], state)).toEqual({
      code: 0,
      stdout: 'ok: system-records, 14 rules, no findings.\n',
      stderr: '',
    });
  });

  test('reads source files with the TypeScript compiler, a package left to node_modules', () => {
    const state = join(parent, 'shop');
    mkdirSync(state);
    runPuni(['burokrat', 'repo', 'init', '--name', 'shop', '--owner', 'acme'], state);
    runGit(state, ['init', '-q']);
    runGit(join(parent, 'shop-records'), ['init', '-q']);
    writeRepositoryFile(state, 'libs/x/src/box.ts', 'export const size = 1;\n');
    writeRepositoryFile(
      state,
      'wiki/box.md',
      '---\npuni-doc-type: wiki-page\ntitle: Box\nread-when: changing the box\n---\n\n[`size`](../libs/x/src/box.ts#size), [`gone`](../libs/x/src/box.ts#gone)\n',
    );
    const run = runPuni(['burokrat', 'check'], state);
    expect([run.code, run.stderr]).toEqual([1, '']);
    expect(run.stdout).toStartWith(
      'docs.references wiki/box.md: line 7 links to ../libs/x/src/box.ts#gone, but libs/x/src/box.ts declares no gone; fix: ',
    );
  });
});
