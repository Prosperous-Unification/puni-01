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
