import { beforeEach, describe, expect, test } from 'bun:test';
import { rejects } from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { emptyCheckpoint } from '@langchain/langgraph-checkpoint';
import { Pool } from 'pg';
import { failureTextFields, isFailureReport, reportFailure } from '@puni-monorepo/shared-failures';
import type { PuniRunStore, PuniRunStoreLocation } from '@puni-monorepo/shared-ports';
import { closeAfterEach } from './containers';
import { createHostRunStores } from './run-stores';
import { removeScratchDirectoriesAfterEach } from './scratch-directories';

const scratchDirectories = removeScratchDirectoriesAfterEach();
const closing = closeAfterEach();

/** A PostgreSQL database the contract may empty, given where one runs: the gate's postgres part. */
const postgresUrl = process.env['PUNI_TEST_POSTGRES_URL'];

/** A store with no run in it, and where it is, so a test can open it again. */
interface Subject {
  readonly location: PuniRunStoreLocation;
}

function openSqlite(): Promise<Subject> {
  const path = join(scratchDirectories.createDirectory('puni-run-stores-'), 'runs.sqlite');
  return Promise.resolve({ location: { kind: 'sqlite', path } });
}

async function openPostgres(url: string): Promise<Subject> {
  const pool = new Pool({ connectionString: url });
  try {
    await pool.query(
      `DROP TABLE IF EXISTS puni_runs, puni_round_journal,
        checkpoints, checkpoint_blobs, checkpoint_writes, checkpoint_migrations`,
    );
  } finally {
    await pool.end();
  }
  return { location: { kind: 'postgres', url } };
}

const subjects: readonly (readonly [string, () => Promise<Subject>])[] = [
  ['SQLite', openSqlite],
  ...(postgresUrl === undefined ? [] : [['PostgreSQL', () => openPostgres(postgresUrl)] as const]),
];

/** A credential-shaped sample, built when the test runs so that no file holds one. */
const githubToken = `${['gh', 'p_'].join('')}${'a1B2'.repeat(9)}`;

/** Long past any skew between the test's clock and the database's. */
const lapsed = 60_000;

/**
 * A lease from now for `milliseconds`, since PostgreSQL leases by its own clock; a negative term
 * has lapsed already, so no test waits for one to.
 */
const term = (holder: string, milliseconds = 60_000) => {
  const now = Date.now();
  return { holder, now, until: now + milliseconds };
};

/**
 * Over each store this host can open: SQLite always, PostgreSQL only where
 * `PUNI_TEST_POSTGRES_URL` names a database it may empty, as the gate's postgres part does. A
 * checkpointer fenced by a lease is SQLite's alone, so the contract leaves fencing out.
 */
describe.each(subjects)('[p10] the run stores contract: %s', (_name, openSubject) => {
  let location: PuniRunStoreLocation;
  let store: PuniRunStore;
  const reopen = async () => closing(await createHostRunStores().open(location));
  beforeEach(async () => {
    ({ location } = await openSubject());
    store = await reopen();
  });

  test('a store holds one run, at a revision each replace moves on', async () => {
    const { records } = store;
    await records.create('run-a', { step: 0 });

    await rejects(records.create('run-b', {}), {
      message: 'the store already holds the run run-a',
    });
    await records.replace('run-a', { step: 1 }, 1);
    await rejects(records.replace('run-a', { step: 9 }, 1), {
      message: 'the run run-a is at revision 2, not 1: another step changed it',
    });
    await rejects(records.replace('none', {}, 1), { message: 'the store holds no run none' });
    expect(await records.list()).toEqual(['run-a']);
    expect(await records.read('run-a')).toEqual({ record: { step: 1 }, revision: 2 });
    expect(await records.read('none')).toBeUndefined();
    expect(await (await reopen()).records.read('run-a')).toEqual({
      record: { step: 1 },
      revision: 2,
    });
  });

  test('a run is lent to one holder until it is given back or its term lapses', async () => {
    const { records } = store;
    await records.create('run', {});

    expect(await records.lease('run', term('step-1'))).toBeUndefined();
    expect(await records.lease('run', term('step-1'))).toBeUndefined();
    expect(await records.lease('run', term('step-2'))).toMatchObject({ heldBy: 'step-1' });
    expect(await records.renew('run', term('step-1', -lapsed))).toBe(true);
    expect(await records.lease('run', term('step-2'))).toBeUndefined();
    expect(await records.renew('run', term('step-1'))).toBe(false);
    await records.release('run', 'step-1');
    expect(await records.lease('run', term('step-3'))).toMatchObject({ heldBy: 'step-2' });
    await records.release('run', 'step-2');
    expect(await records.lease('run', term('step-3'))).toBeUndefined();
    await rejects(records.lease('none', term('step')), { message: 'the store holds no run none' });
  });

  test('only the holder of the lease renews it and replaces the run as that holder', async () => {
    const { records } = store;
    await records.create('run', {});
    await records.lease('run', term('step-1'));

    expect(await records.renew('run', term('step-1'))).toBe(true);
    expect(await records.renew('run', term('step-2'))).toBe(false);
    expect(await records.renew('none', term('step-1'))).toBe(false);
    await records.replace('run', { step: 1 }, 1, 'step-1');
    await rejects(records.replace('run', { step: 2 }, 2, 'step-2'), {
      message: 'the step step-2 no longer holds the lease of the run run',
    });
    expect(await records.read('run')).toEqual({ record: { step: 1 }, revision: 2 });
  });

  test("a round's tries are journalled only while the writer holds the lease", async () => {
    const { records, journal } = store;
    await records.create('run', {});
    const tryOne = { executionKey: 'key-1', tryNumber: 1, holder: 'step-1' };

    expect(await journal.begin('run', { ...tryOne, entry: { decision: 'perform' } })).toBe(false);
    await records.lease('run', term('step-1'));
    expect(await journal.begin('run', { ...tryOne, entry: { decision: 'perform' } })).toBe(true);
    expect(await journal.begin('run', { ...tryOne, entry: { decision: 'handOut' } })).toBe(false);
    expect(await journal.write('run', { ...tryOne, entry: { s: 1 }, holder: 'step-2' })).toBe(
      false,
    );
    expect(await journal.write('run', { ...tryOne, entry: { s: 1 } })).toBe(true);
    expect(await journal.write('run', { ...tryOne, entry: { s: 2 }, finished: true })).toBe(true);
    expect(await journal.write('run', { ...tryOne, entry: { s: 3 }, finished: true })).toBe(false);
    expect(
      await journal.begin('run', { ...tryOne, tryNumber: 2, entry: { decision: 'perform' } }),
    ).toBe(true);
    expect(
      await journal.begin('run', { ...tryOne, executionKey: 'key-0', entry: { decision: 'x' } }),
    ).toBe(true);

    const reopened = await reopen();
    expect(await reopened.journal.tries('run', 'key-1')).toEqual([
      { executionKey: 'key-1', tryNumber: 1, entry: { s: 2 }, finished: true },
      { executionKey: 'key-1', tryNumber: 2, entry: { decision: 'perform' }, finished: false },
    ]);
    expect((await reopened.journal.list('run')).map((round) => round.executionKey)).toEqual([
      'key-1',
      'key-1',
      'key-0',
    ]);
    expect(await reopened.journal.tries('other', 'key-1')).toEqual([]);
  });

  test('failure text in a run record is stored as [redacted]; its report is kept as made', async () => {
    const { records } = store;
    const reporting = reportFailure(new Error('the step threw'));
    if (!reporting.reported) throw new Error(reporting.reason);
    const report = reporting.reports.diagnostic;
    const attempt = (key: string) => ({
      [key]: `refused: ${githubToken}`,
      report,
      impediment: { kind: 'secret', problem: `no ${githubToken}` },
    });
    await records.create('run', { steps: failureTextFields.map(attempt) });
    await records.replace('run', { steps: failureTextFields.map(attempt), at: 1 }, 1);

    const read = await (await reopen()).records.read('run');
    expect(JSON.stringify(read)).not.toContain(githubToken);
    expect(read?.record).toEqual({
      steps: failureTextFields.map((key) => ({
        [key]: 'refused: [redacted]',
        report,
        impediment: { kind: 'secret', problem: 'no [redacted]' },
      })),
      at: 1,
    });
    const [first] = (read?.record as { steps: { report: unknown }[] }).steps;
    expect(isFailureReport(first?.report)).toBe(true);
  });

  test("failure text in a round's journal entry is stored as [redacted]", async () => {
    const { records, journal } = store;
    await records.create('run', {});
    await records.lease('run', term('step-1'));
    const tryOne = { executionKey: 'key-1', tryNumber: 1, holder: 'step-1' };
    const outcome = { kind: 'failed', reason: `codex: ${githubToken}` };

    await journal.begin('run', { ...tryOne, entry: { outcome } });
    await journal.begin('run', { ...tryOne, tryNumber: 2, entry: { outcome } });
    await journal.write('run', { ...tryOne, entry: { outcome, said: githubToken } });

    const tries = await (await reopen()).journal.tries('run', 'key-1');
    expect(JSON.stringify(tries)).not.toContain(githubToken);
    expect(tries.map((tried) => tried.entry)).toEqual([
      { outcome: { kind: 'failed', reason: 'codex: [redacted]' }, said: '[redacted]' },
      { outcome: { kind: 'failed', reason: 'codex: [redacted]' } },
    ]);
  });

  test("the checkpointer and a holder's keep a thread's checkpoints and writes", async () => {
    const { records } = store;
    await records.create('run', {});
    await records.lease('run', term('step-1'));
    const thread = { configurable: { thread_id: 'run', checkpoint_ns: '' } };
    const id = randomUUID();

    const kept = await store
      .checkpointerFor('step-1')
      .put(thread, { ...emptyCheckpoint(), id }, { source: 'input', step: -1, parents: {} }, {});
    await store.checkpointer.putWrites(kept, [['answer', 'on time']], 'task-a');

    const tuple = await (await reopen()).checkpointer.getTuple(thread);
    expect(tuple?.checkpoint.id).toBe(id);
    expect(tuple?.metadata).toMatchObject({ source: 'input', step: -1 });
    expect(tuple?.pendingWrites).toEqual([['task-a', 'answer', 'on time']]);
  });
});
