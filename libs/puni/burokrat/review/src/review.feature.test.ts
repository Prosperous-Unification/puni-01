import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { rejects } from 'node:assert/strict';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { removeScratchDirectoriesAfterEach } from '@puni-monorepo/shared-testing';
import type { PuniTestReviewHost } from './review.test-host';

const scratchDirectories = removeScratchDirectoriesAfterEach();

describe('[p20] review', () => {
  let host: PuniTestReviewHost;

  beforeEach(async () => {
    // eslint-disable-next-line no-restricted-syntax -- a named case fails, not breaks, before what its fixture loads exists
    const { openReviewHost } = await import('./review.test-host');
    host = openReviewHost(scratchDirectories);
  });
  afterEach(async () => {
    await host.close();
  });

  test("a bare start of a commit review journals HEAD's brief at the state path", async () => {
    const state = join(host.parent, 'review.json');

    const task = await host.start(state);

    expect(task).toEqual({ ...host.brief(), kind: 'discover', run: 1 });
    expect(host.reviewJournal.read(state)).toEqual({ input: host.brief(), results: [] });
  });
});

describe('[p20] review snapshot refs under a workflow run', () => {
  let host: PuniTestReviewHost;
  let state: string;
  let other: string;

  beforeEach(async () => {
    // eslint-disable-next-line no-restricted-syntax -- a named case fails, not breaks, before what its fixture loads exists
    const { openReviewHost } = await import('./review.test-host');
    host = openReviewHost(scratchDirectories);
    state = join(host.parent, 'review.json');
    other = join(host.parent, 'other-review.json');
    writeFileSync(join(host.root, 'local.txt'), 'uncommitted\n');
  });
  afterEach(async () => {
    await host.close();
  });

  const refOf = (runId: string) => `refs/puni/snapshots/${runId}`;

  function snapshotRefs(): readonly string[] {
    return host
      .git(host.root, 'for-each-ref', '--format=%(refname) %(objectname)', 'refs/puni/')
      .split('\n')
      .filter(Boolean);
  }

  async function startedSnapshot(at: string, runId: string) {
    const task = await host.start(at, { workingTree: true, runId });
    if (
      task.kind !== 'discover' ||
      task.snapshotRef === undefined ||
      task.snapshotCommit === undefined
    )
      throw new Error(`the start at ${at} kept no snapshot ref`);
    return { ref: task.snapshotRef, snapshotCommit: task.snapshotCommit };
  }

  // A snapshot commit of HEAD's tree, as a start that stopped before journaling wrote one.
  function strayCommit(message: string): string {
    return host.git(
      host.root,
      '-c',
      'user.name=t',
      '-c',
      'user.email=t@t',
      'commit-tree',
      'HEAD^{tree}',
      '-m',
      message,
    );
  }

  // The start intent the journal holds beside `at` while a start is between publishing its ref
  // and creating its journal, written as the raw file a stopped start leaves.
  function plantStartIntent(at: string, ref: string, snapshotCommit: string): string {
    const intent = `${at}.start.json`;
    writeFileSync(
      intent,
      `${JSON.stringify({ runId: 'run-a', root: host.root, ref, snapshotCommit })}\n`,
    );
    return intent;
  }

  test('a start retried under its run id after one stopped between publishing its ref and creating its journal releases that ref and starts, and leaves a ref another journal published under the run id', async () => {
    const ref = refOf('run-a');
    const stopped = strayCommit('stopped start');
    host.git(host.root, 'update-ref', ref, stopped);
    const intent = plantStartIntent(state, ref, stopped);

    const retried = await startedSnapshot(state, 'run-a');
    expect(retried.ref).toBe(ref);
    expect(retried.snapshotCommit).not.toBe(stopped);
    expect(snapshotRefs()).toEqual([`${ref} ${retried.snapshotCommit}`]);
    expect(existsSync(intent)).toBe(false);

    const otherIntent = plantStartIntent(other, ref, strayCommit('another stopped start'));
    await rejects(host.start(other, { workingTree: true, runId: 'run-a' }), {
      message: new RegExp(`the snapshot ref ${ref} already exists in `, 'u'),
    });
    expect(snapshotRefs()).toEqual([`${ref} ${retried.snapshotCommit}`]);
    expect(existsSync(otherIntent)).toBe(false);
    expect(existsSync(other)).toBe(false);
  });

  test('refiling a review after a later review under the same run id has created its ref again returns the first filing and leaves that ref', async () => {
    await startedSnapshot(state, 'run-a');
    await host.complete(state, { runId: 'run-a' });
    const first = await host.file(state, { runId: 'run-a' });
    expect(snapshotRefs()).toEqual([]);

    const later = await startedSnapshot(other, 'run-a');
    expect(await host.file(state, { runId: 'run-a' })).toEqual(first);
    expect(snapshotRefs()).toEqual([`${later.ref} ${later.snapshotCommit}`]);
  });

  test("a review whose ref was deleted by hand and published again by a later review under the same run id leaves that review's ref when it is first filed", async () => {
    const earlier = await startedSnapshot(state, 'run-a');
    host.git(host.root, 'update-ref', '-d', earlier.ref);
    const later = await startedSnapshot(other, 'run-a');
    expect(later.ref).toBe(earlier.ref);
    await host.complete(state, { runId: 'run-a' });

    const filed = await host.file(state, { runId: 'run-a' });
    expect(filed.path).toMatch(/^bur\/findings\//u);
    expect(snapshotRefs()).toEqual([`${later.ref} ${later.snapshotCommit}`]);
  });

  test('a start whose workflow run id is not one valid ref component is refused naming it and writes no ref', async () => {
    for (const runId of ['a..b', 'bad/id', 'run.lock', '.hidden', 'trailing.', 'with space']) {
      await rejects(host.start(state, { workingTree: true, runId }), {
        message: new RegExp(`^the run id ${JSON.stringify(runId).replace(/[.]/gu, '\\.')} `, 'u'),
      });
      expect(snapshotRefs()).toEqual([]);
      expect(existsSync(state)).toBe(false);
    }
  });
});
