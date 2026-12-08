import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { puniCommandBindings } from './main';

const root = new URL('../../../../', import.meta.url).pathname;

/** The text of every test file git tracks under apps and libs. */
function readTests(): string {
  const listed = Bun.spawnSync(['git', 'ls-files', '-z', '--', 'apps', 'libs'], { cwd: root });
  return listed.stdout
    .toString()
    .split('\0')
    .filter((path) => path.endsWith('.test.ts'))
    .map((path) => readFileSync(join(root, path), 'utf8'))
    .join('\n');
}

describe('[p20] every command', () => {
  test('has a test that parses a command line into its request', () => {
    const tests = readTests();
    expect(
      Object.keys(puniCommandBindings).filter((path) => !tests.includes(`kind: '${path}'`)),
    ).toEqual([]);
  });
});
