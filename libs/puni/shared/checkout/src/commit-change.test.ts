import { expect, test } from 'bun:test';
import { throws } from 'node:assert/strict';
import { createMemoryHost } from '@puni-monorepo/shared-testing';
import type { PuniGit } from '@puni-monorepo/shared-ports';
import { createCheckoutFiles } from './checkout-files.resource';
import { PuniCommitsUnlistable } from './failures';

const parent = 'a'.repeat(40);
const commit = 'b'.repeat(40);

/** The change of one commit that touches `a.ts`, read through a git that answers `read` for its texts. */
function changeOf(read: PuniGit['readCommittedText']) {
  const { services } = createMemoryHost({});
  const git: PuniGit = {
    ...services.git(),
    listCommits: () => ({
      commits: [{ fullHash: commit, shortHash: 'bbbbbbb', message: 'm', addedLines: [] }],
    }),
    listCommitPaths: () => ({ parents: [parent], paths: ['a.ts'] }),
    readCommittedText: read,
  };
  const files = createCheckoutFiles({ fileSystem: services.fileSystem(), git });
  const [first] = files.openCommits('/repo', 'base', 'head');
  return () => first?.readChange();
}

test('[p30] a text git cannot read fails the change, naming the path and the commit', () => {
  const read = changeOf((_root, at) =>
    at === parent ? { failure: 'bad object' } : { text: 'export const a = 1;\n' },
  );
  throws(
    read,
    (caught) =>
      caught instanceof PuniCommitsUnlistable &&
      caught.message.includes(`cannot read a.ts at ${parent}: bad object`),
  );
});

test('[p20] a path that is no regular file, or not there, is absent', () => {
  const read = changeOf((_root, at) => (at === parent ? { irregular: true } : { absent: true }));
  expect(read()).toEqual({ message: 'm', files: [{ path: 'a.ts' }] });
});

const side = 'c'.repeat(40);

/** What a merge of `parents` does, through a git where only the commits `holding` hold the base. */
function integrationOf(holding: readonly string[], overrides: Partial<PuniGit> = {}) {
  const texts: Readonly<Record<string, Readonly<Record<string, string>>>> = {
    [parent]: { 'a.ts': 'one', 'b.ts': 'b' },
    [side]: { 'a.ts': 'two', 'c.ts': 'c' },
    [commit]: { 'a.ts': 'one', 'b.ts': 'b', 'd.ts': 'd' },
  };
  const textOf = (at: string, path: string) => texts[at]?.[path];
  const git: PuniGit = {
    ...createMemoryHost({}).services.git(),
    listCommits: () => ({
      commits: [{ fullHash: commit, shortHash: 'bbbbbbb', message: 'm', addedLines: [] }],
    }),
    listCommitPaths: () => ({ parents: [parent, side], paths: ['d.ts'] }),
    containsCommit: (_root, tip) => ({ holds: holding.includes(tip) }),
    listCommittedFiles: (_root, at) => ({ files: Object.keys(texts[at] ?? {}) }),
    findCommittedBlob: (_root, at, path) => {
      const blob = textOf(at, path);
      return blob === undefined ? { absent: true } : { blob };
    },
    readCommittedText: (_root, at, path) => {
      const text = textOf(at, path);
      return text === undefined ? { absent: true } : { text };
    },
    ...overrides,
  };
  const files = createCheckoutFiles({
    fileSystem: createMemoryHost({}).services.fileSystem(),
    git,
  });
  const [first] = files.openCommits('/repo', 'base', 'head');
  if (first === undefined) throw new Error('the range lists no commit');
  return first.readIntegration((path) => path !== 'c.ts');
}

test.each([
  ['the first parent where both hold the base', [parent, side]],
  ['the first parent where neither does', []],
])('[p20] a merge is compared with %s', (_which, holding) => {
  const change = integrationOf(holding);
  expect(change.files).toEqual([{ path: 'd.ts', before: undefined, after: 'd' }]);
  expect([change.readResult('b.ts'), change.readResult('c.ts')]).toEqual(['b', undefined]);
});

test('[p20] a merge whose second parent alone holds the base is compared with it, in selected paths', () => {
  expect(integrationOf([side]).files).toEqual([
    { path: 'a.ts', before: 'two', after: 'one' },
    { path: 'b.ts', before: undefined, after: 'b' },
    { path: 'd.ts', before: undefined, after: 'd' },
  ]);
});

test.each<[string, Partial<PuniGit>]>([
  ['its paths', { listCommitPaths: () => ({ failure: 'bad object' }) }],
  ['which parent holds the base', { containsCommit: () => ({ failure: 'bad object' }) }],
  ['the files of a parent', { listCommittedFiles: () => ({ failure: 'bad object' }) }],
  ['a blob', { findCommittedBlob: () => ({ failure: 'bad object' }) }],
])('[p30] a merge git cannot tell %s of fails, naming the commit', (_what, overrides) => {
  throws(
    () => integrationOf([side], overrides),
    (caught) =>
      caught instanceof PuniCommitsUnlistable &&
      caught.message.includes(commit) &&
      caught.message.includes('bad object'),
  );
});
