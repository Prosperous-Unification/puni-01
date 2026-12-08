import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import {
  removeScratchDirectoriesAfterEach,
  writeRepositoryFile,
} from '@puni-monorepo/shared-testing';
import { type PuniTestCheckHost, openCheckHost } from './check.test-host';
import { makeRepository } from './repository-pair.test-host';
import { latestRulesVersion } from './rule-set.rule';

const scratchDirectories = removeScratchDirectoriesAfterEach();
const source = 'apps/one/src/tea.ts';
const page = 'apps/one/tea.md';
const code = (parameter: string, doc = 'Brews.', body = 'return;') =>
  `/** ${doc} */\nexport function brew(${parameter}): void { ${body} }\n`;
const command = (kind: string, description = 'Old.') =>
  `const p = { x: option('--leaf', ${kind}(), { description: message\`${description}\` }) };\n`;

let root = '';
let host: PuniTestCheckHost;
beforeAll(() => {
  host = openCheckHost();
});
afterAll(async () => {
  await host.close();
});

function git(...args: string[]): void {
  const child = Bun.spawnSync(['git', '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
    cwd: root,
    stdout: 'pipe',
    stderr: 'pipe',
  });
  if (child.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${child.stderr.toString()}`);
}

/** Commits `files`, `undefined` removing one, with `message`. */
function commit(files: Readonly<Record<string, string | undefined>>, message = 'change'): void {
  for (const [path, text] of Object.entries(files)) {
    if (text === undefined) rmSync(join(root, path));
    else writeRepositoryFile(root, path, text);
  }
  git('add', '-A');
  git('commit', '-q', '--allow-empty', '-m', message);
}

/** The names whose documentation the commits since `base` did not change. */
async function found(): Promise<readonly string[]> {
  const { stdout } = await host.runCheck({ commits: 'base..HEAD' }, root);
  return [...stdout.matchAll(/^changes\.docs \S+ changes (\S+) and not/gmu)].map(
    ([, name = '']) => name,
  );
}

function start(rulesVersion = latestRulesVersion): void {
  root = makeRepository(scratchDirectories, rulesVersion);
  commit({ [source]: code('x: string'), [page]: '# Tea\n\nUse `brew`.\n\nMore.\n' });
  git('tag', 'base');
}

describe('[p20] a commit that changes what a file offers', () => {
  beforeEach(() => {
    start();
  });

  test('is found where its documentation stays', async () => {
    commit({ [source]: code('x: number') });
    expect(await found()).toEqual(['brew']);
  });

  test.each<[string, Readonly<Record<string, string>>]>([
    ['its JSDoc changes', { [source]: code('x: number', 'Brews numbers.') }],
    [
      'the passage that names it changes',
      { [source]: code('x: number'), [page]: '# Tea\n\nUse `brew` with a number.\n\nMore.\n' },
    ],
    ['only its body changes', { [source]: code('x: string', 'Brews.', 'throw x;') }],
  ])('passes where %s', async (_what, files) => {
    commit(files);
    expect(await found()).toEqual([]);
  });

  test.each([
    ['another line of the right page', '# Tea\n\nUse `brew`.\n\nMuch more.\n'],
    ['a passage that names a longer word', '# Tea\n\nUse `brew`.\n\nThe brewery.\n'],
  ])('is found where what changes is %s', async (_what, text) => {
    commit({ [source]: code('x: number'), [page]: text });
    expect(await found()).toEqual(['brew']);
  });

  test('is found where the new one has no documentation at all', async () => {
    commit({ [source]: 'export function brew(x: number): void {}\n' });
    expect(await found()).toEqual(['brew']);
  });

  test('passes with a line of its message that says why, and not without a reason', async () => {
    commit({ [source]: code('x: number') }, 'change\n\nDocs: none - a rename only');
    expect(await found()).toEqual([]);
    commit({ [source]: code('x: boolean') }, 'change\n\nDocs: none - ');
    expect(await found()).toEqual(['brew']);
  });

  test('is judged by itself: another commit documents nothing for it', async () => {
    commit({ [source]: code('x: number') });
    commit({ [source]: code('x: number', 'Brews numbers.') });
    expect(await found()).toEqual(['brew']);
  });

  test('passes in a file only tests read, and where the file or the declaration is new or gone', async () => {
    const tests = 'apps/one/src/tea.test.ts';
    commit({ [tests]: code('x: string'), [source]: `${code('x: string')}export const a = 1;\n` });
    commit({ [tests]: code('x: number'), [source]: code('x: string') });
    commit({ [source]: undefined });
    expect(await found()).toEqual([]);
  });

  test('is found in the commit a merge brings, and not again in the merge', async () => {
    git('checkout', '-q', '-b', 'side');
    commit({ [source]: code('x: number') });
    git('checkout', '-q', '-');
    commit({ 'apps/one/notes.txt': 'a\n' });
    git('merge', '-q', '--no-ff', '-m', 'merge', 'side');
    expect(await found()).toEqual(['brew']);
  });

  test('passes where the passage names it by the name it is exported as', async () => {
    const aliased = (parameter: string) =>
      `type Local = (${parameter}) => void;\nexport { Local as Brewer };\n`;
    commit({ [source]: aliased('x: string') }, 'Docs: none - the start');
    git('tag', '-f', 'base');
    commit({ [source]: aliased('x: number'), [page]: '# Tea\n\nUse `Brewer`.\n\nMore.\n' });
    expect(await found()).toEqual([]);
  });

  test('passes in a JavaScript file, which the rule does not judge', async () => {
    const script = 'apps/one/src/lib.js';
    commit({ [script]: '/** Brews. */\nexport function brew(x) {}\n' }, 'Docs: none - the start');
    git('tag', '-f', 'base');
    commit({ [script]: '/** Brews. */\nexport function brew(x, y) {}\n' });
    expect(await found()).toEqual([]);
  });

  test('is found where a merge resolves a conflict with a type neither side has', async () => {
    git('checkout', '-q', '-b', 'side');
    commit({ [source]: code('x: number') }, 'side\n\nDocs: none - a test');
    git('checkout', '-q', '-');
    commit({ [source]: code('x: boolean') }, 'main\n\nDocs: none - a test');
    const merge = Bun.spawnSync(['git', 'merge', '-q', 'side'], { cwd: root, stderr: 'pipe' });
    expect(merge.exitCode).not.toBe(0);
    commit({ [source]: code('x: bigint') }, 'merge');
    expect(await found()).toEqual(['brew']);
  });

  test('is found where a moved file changes it, and passes a move alone', async () => {
    const moved = 'apps/one/src/pot.ts';
    commit({ [source]: undefined, [moved]: code('x: string') });
    expect(await found()).toEqual([]);
    commit({ [moved]: undefined, [source]: code('x: number') });
    expect(await found()).toEqual(['brew']);
  });
});

describe("[p20] a commit that changes a command's options", () => {
  beforeEach(() => {
    root = makeRepository(scratchDirectories, latestRulesVersion);
    commit({ [source]: command('string'), [page]: '# Tea\n\nGive `--leaf`.\n\nMore.\n' });
    git('tag', 'base');
  });

  test.each<[string, string]>([
    ['one takes another value', command('integer')],
    ['one is removed', 'const p = {};\n'],
    ['one is added without a description', `${command('string')}option('--cup');\n`],
  ])('is found where %s', async (_what, text) => {
    commit({ [source]: text });
    expect(await found()).toEqual([text.includes('--cup') ? '--cup' : '--leaf']);
  });

  test.each<[string, string, string, string]>([
    [
      'a flag is removed',
      "flag('--defer', { description: message`Later.` })",
      "constant('now')",
      '--defer',
    ],
    [
      'an optional option becomes required',
      "optional(option('--size', string()))",
      "option('--size', string())",
      '--size',
    ],
    [
      'a default changes',
      "withDefault(option('--from', string()), 'HEAD')",
      "withDefault(option('--from', string()), 'main')",
      '--from',
    ],
    [
      'an argument takes another value',
      "argument(string({ metavar: 'NAME' }), { description: message`Its name.` })",
      "argument(integer({ metavar: 'NAME' }), { description: message`Its name.` })",
      'NAME',
    ],
  ])('is found where %s', async (_what, before, after, name) => {
    commit({ [source]: `const q = { y: ${before} };\n` }, 'Docs: none - the start');
    git('tag', '-f', 'base');
    commit({ [source]: `const q = { y: ${after} };\n` });
    expect(await found()).toEqual([name]);
  });

  test('passes where the passage names it by another of its names', async () => {
    const both = (kind: string) => `const p = { x: option('-l', '--leaf', ${kind}()) };\n`;
    commit({ [source]: both('string') }, 'Docs: none - the start');
    git('tag', '-f', 'base');
    commit({ [source]: both('integer'), [page]: '# Tea\n\nGive `--leaf` a number.\n\nMore.\n' });
    expect(await found()).toEqual([]);
  });

  test('of one name twice in a file is judged by each, not against the other', async () => {
    const two = (second: string, more = '') =>
      `${command('string')}const q = { y: option('--leaf', ${second}()) };\n${more}`;
    commit({ [source]: two('integer') }, 'Docs: none - the start');
    git('tag', '-f', 'base');
    commit({ [source]: two('integer', 'const r = 1;\n') });
    expect(await found()).toEqual([]);
    commit({ [source]: two('boolean') });
    expect(await found()).toEqual(['--leaf']);
  });

  test('is found where the file that declares one is gone', async () => {
    commit({ [source]: undefined });
    expect(await found()).toEqual(['--leaf']);
  });

  test('passes where its description or the page that names it changes', async () => {
    commit({ [source]: command('integer', 'A number.') });
    commit({ [source]: 'const p = {};\n', [page]: '# Tea\n\nMore.\n' });
    expect(await found()).toEqual([]);
  });
});

test('[p30] below its rules version the rule judges nothing', async () => {
  start(7);
  commit({ [source]: code('x: number') });
  expect(await found()).toEqual([]);
});
