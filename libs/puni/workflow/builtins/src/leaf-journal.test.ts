import { rejects } from 'node:assert/strict';
import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { removeScratchDirectoriesAfterEach } from '@puni-monorepo/shared-testing';
import { createLeafJournal } from './leaf-journal';

const scratchDirectories = removeScratchDirectoriesAfterEach();

/** A credential-shaped sample, built when the test runs so that no file holds one. */
const githubToken = `${['gh', 'p_'].join('')}${'a1B2'.repeat(9)}`;

const files = {
  readText: (path: string) => (existsSync(path) ? readFileSync(path, 'utf8') : undefined),
  writeText: (path: string, text: string) => {
    writeFileSync(path, text);
  },
};

describe('[p10] the leaf journal of a build', () => {
  test('a failed reason and a delivery holding a credential are stored as [redacted]', async () => {
    const path = join(scratchDirectories.createDirectory('puni-leaf-journal-'), 'leaves.json');
    const journal = createLeafJournal(files, path);

    await journal.write('010', { state: 'failed', failures: 3, reason: `push: ${githubToken}` });
    await journal.write('020', { state: 'done', failures: 0, delivery: `pr ${githubToken}` });

    const stored = readFileSync(path, 'utf8');
    expect(stored).not.toContain(githubToken);
    expect(Object.fromEntries(await journal.read())).toEqual({
      '010': { state: 'failed', failures: 3, reason: 'push: [redacted]' },
      '020': { state: 'done', failures: 0, delivery: 'pr [redacted]' },
    });
  });
});

test('[p20] older starts and completed siblings survive reopening a journal with a proof receipt', async () => {
  const path = join(scratchDirectories.createDirectory('puni-leaf-journal-'), 'leaves.json');
  const done = { state: 'done' as const, delivery: 'merged', failures: 1 };
  writeFileSync(path, JSON.stringify({ '010': { state: 'started', failures: 2 }, '020': done }));
  const journal = createLeafJournal(files, path);
  expect((await journal.read()).get('010')).toEqual({ state: 'started', failures: 2 });
  const resumed = {
    state: 'started' as const,
    attempt: 3,
    failures: 2,
    holder: 'successor',
    runId: 'run',
    proof: 'proof',
    earlier: githubToken,
  };
  await journal.write('010', resumed);
  const worktree = { directory: '/worktree', base: 'base', receipt: 'original' };
  await journal.bindWorktree('010', 3, worktree);
  await rejects(
    createLeafJournal(files, path).bindWorktree('010', 3, { ...worktree, receipt: 'replacement' }),
    /does not match its worktree receipt/u,
  );
  expect(Object.fromEntries(await createLeafJournal(files, path).read())).toEqual({
    '010': { ...resumed, worktree, earlier: '[redacted]' },
    '020': done,
  });
});
