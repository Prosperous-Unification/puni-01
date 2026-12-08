import { afterEach, describe, expect, test } from 'bun:test';
import { rejects } from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { emptyCheckpoint } from '@langchain/langgraph-checkpoint';
import { PuniRunStoreUnopened } from './failures';
import { createRunStores } from './run-stores.repository';

const directories: string[] = [];

/** `url` with a fixture user and password set, so no credential is written in this file. */
function withCredential(url: string): string {
  const parsed = new URL(url);
  parsed.username = 'fixture';
  parsed.password = 'not-a-secret';
  return parsed.toString();
}
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

describe('[p20] the run stores of this host', () => {
  test('a SQLite file keeps a checkpoint across openings', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'puni-run-stores-'));
    directories.push(directory);
    const location = { kind: 'sqlite', path: join(directory, 'runs.sqlite') } as const;
    const stores = createRunStores();
    const config = { configurable: { thread_id: 't', checkpoint_ns: '' } };
    const first = await stores.open(location);
    await first.checkpointer.put(
      config,
      {
        v: 4,
        id: '1',
        ts: '2031-01-01T00:00:00Z',
        channel_values: {},
        channel_versions: {},
        versions_seen: {},
      },
      { source: 'input', step: 0, parents: {} },
      {},
    );
    await first.close();

    const second = await stores.open(location);
    const tuple = await second.checkpointer.getTuple(config);
    await second.close();

    expect(tuple?.checkpoint.id).toBe('1');
  });

  test.each([
    [
      { kind: 'sqlite' as const, path: 'runs.sqlite' },
      'cannot open the run store runs.sqlite: the path is not absolute',
    ],
    [
      { kind: 'postgres' as const, url: withCredential('mysql://127.0.0.1/db') },
      'cannot open the run store mysql://127.0.0.1/db: the URL is not postgres:// or postgresql://',
    ],
  ])('%j is refused naming it', async (location, message) => {
    await rejects(createRunStores().open(location), (caught: unknown) => {
      expect(caught).toBeInstanceOf(PuniRunStoreUnopened);
      expect((caught as Error).message).toBe(message);
      return true;
    });
  });

  test('an unreachable PostgreSQL store is refused without its password', async () => {
    await rejects(
      createRunStores().open({
        kind: 'postgres',
        url: withCredential('postgres://127.0.0.1:1/runs'),
      }),
      (caught: unknown) =>
        caught instanceof PuniRunStoreUnopened &&
        caught.message.startsWith('cannot open the run store postgres://127.0.0.1:1/runs: ') &&
        !caught.message.includes('not-a-secret'),
    );
  });

  test('keeps one run record at revisions, refusing a stale replace and a second run', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'puni-run-stores-'));
    directories.push(directory);
    const store = await createRunStores().open({
      kind: 'sqlite',
      path: join(directory, 'runs.sqlite'),
    });
    const { records } = store;

    await records.create('run-a', { step: 0 });
    await rejects(records.create('run-a', {}), {
      message: 'the store already holds the run run-a',
    });
    await rejects(records.create('run-b', {}), {
      message: 'the store already holds the run run-a',
    });
    await records.replace('run-a', { step: 1 }, 1);
    await rejects(records.replace('run-a', { step: 9 }, 1), {
      message: 'the run run-a is at revision 2, not 1: another step changed it',
    });

    expect(await records.list()).toEqual(['run-a']);
    expect(await records.read('run-a')).toEqual({ record: { step: 1 }, revision: 2 });
    expect(await records.read('none')).toBeUndefined();
    await store.close();
  });

  test('lends a run to one holder until its lease expires or is given back', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'puni-run-stores-'));
    directories.push(directory);
    const store = await createRunStores().open({
      kind: 'sqlite',
      path: join(directory, 'runs.sqlite'),
    });
    const { records } = store;
    await records.create('run', {});

    expect(
      await records.lease('run', { holder: 'step-1', now: 1_000, until: 2_000 }),
    ).toBeUndefined();
    expect(await records.lease('run', { holder: 'step-2', now: 1_500, until: 2_500 })).toEqual({
      heldBy: 'step-1',
      until: 2_000,
    });
    expect(
      await records.lease('run', { holder: 'step-2', now: 2_001, until: 3_000 }),
    ).toBeUndefined();
    await records.release('run', 'step-1');
    expect(await records.lease('run', { holder: 'step-3', now: 2_100, until: 3_100 })).toEqual({
      heldBy: 'step-2',
      until: 3_000,
    });
    await records.release('run', 'step-2');
    expect(
      await records.lease('run', { holder: 'step-3', now: 2_200, until: 3_200 }),
    ).toBeUndefined();
    await rejects(records.lease('none', { holder: 'step', now: 0, until: 1 }), {
      message: 'the store holds no run none',
    });
    await store.close();
  });

  test('renews a lease only for the holder that still holds it', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'puni-run-stores-'));
    directories.push(directory);
    const store = await createRunStores().open({
      kind: 'sqlite',
      path: join(directory, 'runs.sqlite'),
    });
    const { records } = store;
    await records.create('run', {});

    expect(
      await records.lease('run', { holder: 'step-1', now: 1_000, until: 2_000 }),
    ).toBeUndefined();
    expect(await records.renew('run', { holder: 'step-1', now: 1_500, until: 3_000 })).toBe(true);
    expect(await records.lease('run', { holder: 'step-2', now: 2_500, until: 3_500 })).toEqual({
      heldBy: 'step-1',
      until: 3_000,
    });
    expect(
      await records.lease('run', { holder: 'step-2', now: 3_001, until: 4_000 }),
    ).toBeUndefined();
    expect(await records.renew('run', { holder: 'step-1', now: 3_100, until: 5_000 })).toBe(false);
    expect(await records.renew('none', { holder: 'step-1', now: 3_100, until: 5_000 })).toBe(false);
    await store.close();
  });

  test('journals tries at a round only while the writer holds the lease', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'puni-run-stores-'));
    directories.push(directory);
    const path = join(directory, 'runs.sqlite');
    const store = await createRunStores().open({ kind: 'sqlite', path });
    const { records, journal } = store;
    await records.create('run', {});

    expect(
      await journal.begin('run', {
        executionKey: 'key-1',
        tryNumber: 1,
        entry: { decision: 'perform' },
        holder: 'step-1',
      }),
    ).toBe(false);
    await records.lease('run', { holder: 'step-1', now: 1_000, until: 2_000 });
    expect(
      await journal.begin('run', {
        executionKey: 'key-1',
        tryNumber: 1,
        entry: { decision: 'perform' },
        holder: 'step-1',
      }),
    ).toBe(true);
    expect(
      await journal.begin('run', {
        executionKey: 'key-1',
        tryNumber: 1,
        entry: { decision: 'handOut' },
        holder: 'step-1',
      }),
    ).toBe(false);
    expect(
      await journal.write('run', {
        executionKey: 'key-1',
        tryNumber: 1,
        entry: { session: 's' },
        holder: 'step-2',
      }),
    ).toBe(false);
    expect(
      await journal.write('run', {
        executionKey: 'key-1',
        tryNumber: 1,
        entry: { session: 's' },
        holder: 'step-1',
      }),
    ).toBe(true);
    expect(
      await journal.write('run', {
        executionKey: 'key-1',
        tryNumber: 1,
        entry: { outcome: 'failed' },
        finished: true,
        holder: 'step-1',
      }),
    ).toBe(true);
    expect(
      await journal.write('run', {
        executionKey: 'key-1',
        tryNumber: 1,
        entry: { outcome: 'replied' },
        finished: true,
        holder: 'step-1',
      }),
    ).toBe(false);
    expect(
      await journal.begin('run', {
        executionKey: 'key-1',
        tryNumber: 2,
        entry: { decision: 'perform' },
        holder: 'step-1',
      }),
    ).toBe(true);
    expect(
      await journal.begin('run', {
        executionKey: 'key-0',
        tryNumber: 1,
        entry: { decision: 'handOut' },
        holder: 'step-1',
      }),
    ).toBe(true);
    await store.close();

    const reopened = await createRunStores().open({ kind: 'sqlite', path });
    expect(await reopened.journal.tries('run', 'key-1')).toEqual([
      { executionKey: 'key-1', tryNumber: 1, entry: { outcome: 'failed' }, finished: true },
      { executionKey: 'key-1', tryNumber: 2, entry: { decision: 'perform' }, finished: false },
    ]);
    expect((await reopened.journal.list('run')).map((round) => round.executionKey)).toEqual([
      'key-1',
      'key-1',
      'key-0',
    ]);
    expect(await reopened.journal.tries('other', 'key-1')).toEqual([]);
    await reopened.close();
  });

  test('refuses the writes of a step whose lease another step took', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'puni-run-stores-'));
    directories.push(directory);
    const store = await createRunStores().open({
      kind: 'sqlite',
      path: join(directory, 'runs.sqlite'),
    });
    const { records } = store;
    await records.create('run', { step: 0 });
    await records.lease('run', { holder: 'step-1', now: 1_000, until: 2_000 });
    const old = store.checkpointerFor('step-1');
    const thread = { configurable: { thread_id: 'run', checkpoint_ns: '' } };
    const kept = await old.put(
      thread,
      { ...emptyCheckpoint(), id: '1' },
      { source: 'input', step: -1, parents: {} },
      {},
    );
    await records.replace('run', { step: 1 }, 1, 'step-1');

    expect(
      await records.lease('run', { holder: 'step-2', now: 3_000, until: 4_000 }),
    ).toBeUndefined();
    const taken = /the step step-1 no longer holds the lease of the run run/u;
    await rejects(records.replace('run', { step: 9 }, 2, 'step-1'), taken);
    await rejects(
      old.put(
        kept,
        { ...emptyCheckpoint(), id: '2' },
        { source: 'loop', step: 0, parents: {} },
        {},
      ),
      taken,
    );
    await rejects(old.putWrites(kept, [['answer', 'late']], 'task-a', ''), taken);
    await records.replace('run', { step: 2 }, 2, 'step-2');
    await store.checkpointerFor('step-2').putWrites(kept, [['answer', 'on time']], 'task-a', '');

    expect(await records.read('run')).toEqual({ record: { step: 2 }, revision: 3 });
    expect((await store.checkpointer.getTuple(thread))?.pendingWrites).toEqual([
      ['task-a', 'answer', 'on time'],
    ]);
    await store.close();
  });
});
