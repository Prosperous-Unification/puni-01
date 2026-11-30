import { describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const root = new URL('../', import.meta.url).pathname;

/** Every file git shows under `directory`, tracked or untracked and not ignored. */
function listVisible(directory: string): string[] {
  const child = Bun.spawnSync(
    ['git', 'ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', directory],
    { cwd: root },
  );
  if (child.exitCode !== 0) throw new Error(`git ls-files failed: ${child.stderr.toString()}`);
  return child.stdout
    .toString()
    .split('\0')
    .filter((path) => path !== '');
}

const isTest = (path: string) => /\.test(-host)?\.ts$/u.test(path);

describe('where code may live', () => {
  test('the app holds only its wiring files besides tests', () => {
    const source = listVisible('apps/puni/cli/src').filter((path) => !isTest(path));
    expect(source.map((path) => path.replace('apps/puni/cli/src/', '')).sort()).toEqual([
      'composition.check.ts',
      'composition.ts',
      'entrypoint.ts',
      'main.ts',
      'package-sdk.ts',
      'package-workflow.ts',
      'package.ts',
      'root-parser.ts',
      'sdk.ts',
      'shipped/AGENTS.d.md.ts',
      'shipped/AGENTS.md',
      'shipped/puni.json',
    ]);
  });

  test('every library with services has module.ts and module.check.ts', () => {
    const files = listVisible('libs');
    const libraries = [
      ...new Set(files.flatMap((path) => /^libs\/[^/]+\/[^/]+\/[^/]+/u.exec(path) ?? [])),
    ];
    const services = libraries.filter((library) =>
      files.some(
        (path) =>
          path === `${library}/src/module.ts` ||
          (path.startsWith(`${library}/src/`) &&
            /\.(command|feature|resource|repository)\.ts$/u.test(path)),
      ),
    );
    expect(services.length).toBeGreaterThan(0);
    const missing = services.flatMap((library) =>
      ['module.ts', 'module.check.ts']
        .map((name) => `${library}/src/${name}`)
        .filter((path) => !existsSync(join(root, path))),
    );
    expect(missing).toEqual([]);
  });

  test('every code file of a library lives in its src directory', () => {
    const code = listVisible('libs').filter((path) => /\.[cm]?[jt]s$/u.test(path));
    expect(code.length).toBeGreaterThan(0);
    expect(code.filter((path) => !/^libs\/[^/]+\/[^/]+\/[^/]+\/src\//u.test(path))).toEqual([]);
  });
});
