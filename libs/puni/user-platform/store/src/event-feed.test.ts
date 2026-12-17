import { describe, expect, test } from 'bun:test';
import { rejects } from 'node:assert/strict';
import type { DBAdapter } from 'better-auth';
import { lte, sql } from 'drizzle-orm';
import type { PuniFeedRead } from '@puni-monorepo/user-platform-ports';
import { openComposedStore } from './repositories/composed-store.test-host';
import { event as postgresEvents } from './tables/postgres';
import { event as sqliteEvents } from './tables/sqlite';

/** PostgreSQL too where a database the tests may empty is given, as in the gate's postgres part. */
const dialects =
  process.env['PUNI_TEST_POSTGRES_URL'] === undefined
    ? (['sqlite'] as const)
    : (['sqlite', 'postgres'] as const);

const day = 24 * 60 * 60 * 1000;
const said = (topic: string, word: string) => ({ topic, kind: 'said', payload: { word } });

async function openFeed(dialect: 'sqlite' | 'postgres') {
  const store = await openComposedStore(dialect);
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { createEventFeed } = await import('./event-feed.repository');
  const feed = createEventFeed({
    storeTransactions: store.transactions,
    storeLocks: store.locks,
    authAdapter: store.authAdapter,
    transactionRunner: store.transactionRunner,
  });
  const append = (topic: string, word: string) =>
    store.transactionRunner.run(() => feed.append(said(topic, word)));
  /** Writes the events up to `cursor` as appended 25 hours ago. */
  const ageThrough = async (cursor: number) => {
    const old = new Date(Date.now() - day - 60 * 60 * 1000);
    const { transactions } = store;
    await (transactions.dialect === 'sqlite'
      ? transactions.database
          .update(sqliteEvents)
          .set({ at: old })
          .where(lte(sqliteEvents.cursor, cursor))
      : transactions.database
          .update(postgresEvents)
          .set({ at: old })
          .where(lte(postgresEvents.cursor, cursor)));
  };
  return { ...store, feed, append, ageThrough };
}

const positions = (read: PuniFeedRead) =>
  read.outcome === 'events'
    ? read.events.map(
        ({ topic, sequence, cursor }) => `${topic}${String(sequence)}@${String(cursor)}`,
      )
    : read.outcome;

describe.each(dialects)('[p20] the event feed: %s', (dialect) => {
  test('counts each topic from 1 without a gap, and an append rolled back leaves nothing', async () => {
    const { feed, append, transactionRunner } = await openFeed(dialect);
    expect(await append('a', 'one')).toBe(1);
    expect(await append('a', 'two')).toBe(2);
    expect(await append('b', 'one')).toBe(1);
    await rejects(
      transactionRunner.run(async () => {
        expect(await feed.append(said('a', 'lost'))).toBe(3);
        throw new Error('rolled back');
      }),
      { message: 'rolled back' },
    );
    expect(await append('a', 'three')).toBe(3);
    const read = await feed.allEvents({ cursor: 0 });
    expect(positions(read)).toEqual(['a1@1', 'a2@2', 'b1@3', 'a3@4']);
    expect(read.outcome === 'events' && read.events.map(({ payload }) => payload)).toEqual([
      { word: 'one' },
      { word: 'two' },
      { word: 'one' },
      { word: 'three' },
    ]);
  });

  test('refuses an append outside a transaction, which could not roll back with its change', async () => {
    const { feed } = await openFeed(dialect);
    await rejects(feed.append(said('a', 'alone')), {
      message: /event of the topic a was appended outside a transaction/u,
    });
  });

  test('reads a topic past a sequence and all topics past a cursor, in the order of commits', async () => {
    const { feed, append } = await openFeed(dialect);
    await append('a', 'one');
    await append('b', 'one');
    const first = await feed.allEvents({ cursor: 0 });
    expect(positions(first)).toEqual(['a1@1', 'b1@2']);
    await append('a', 'two');
    expect(positions(await feed.allEvents({ cursor: 2 }))).toEqual(['a2@3']);
    expect(positions(await feed.topicEvents('a', { sequence: 1 }))).toEqual(['a2@3']);
    expect(positions(await feed.topicEvents('a', { sequence: 0 }))).toEqual(['a1@1', 'a2@3']);
    expect(positions(await feed.topicEvents('unheard', { sequence: 0 }))).toEqual([]);
  });

  test('prunes the events older than 24 hours, after which a read from before them is too old', async () => {
    const { feed, append, ageThrough } = await openFeed(dialect);
    await append('a', 'one');
    await append('a', 'two');
    await append('b', 'one');
    await ageThrough(2);
    await feed.prune(new Date(Date.now() - day));
    expect(positions(await feed.allEvents({ cursor: 0 }))).toBe('resume-too-old');
    expect(positions(await feed.allEvents({ cursor: 1 }))).toBe('resume-too-old');
    expect(positions(await feed.allEvents({ cursor: 2 }))).toEqual(['b1@3']);
    // The head stays where the last append left it, for a reader that starts there.
    expect(await feed.lastCursor()).toBe(3);
    // The topic has no event left, and still tells a reader behind it.
    expect(positions(await feed.topicEvents('a', { sequence: 1 }))).toBe('resume-too-old');
    expect(positions(await feed.topicEvents('a', { sequence: 2 }))).toEqual([]);
    expect(positions(await feed.topicEvents('b', { sequence: 0 }))).toEqual(['b1@3']);
  });

  test('gives an append to a topic pruned empty the next sequence, not 1', async () => {
    const { feed, append, ageThrough } = await openFeed(dialect);
    expect(await feed.lastCursor()).toBe(0);
    await append('a', 'one');
    await append('a', 'two');
    await ageThrough(2);
    await feed.prune(new Date(Date.now() - day));
    expect(positions(await feed.topicEvents('a', { sequence: 2 }))).toEqual([]);
    expect(await append('a', 'three')).toBe(3);
    expect(positions(await feed.topicEvents('a', { sequence: 2 }))).toEqual(['a3@3']);
  });
});

describe('[p20] the event feed over ports in memory', () => {
  test('takes the lock event-feed before any other statement of an append or a prune', async () => {
    const sent: string[] = [];
    const states: Readonly<Record<string, unknown>> = {
      feed_topic: { lastSequence: 1, lastPrunedSequence: 0 },
      feed_cursor: { lastCursor: 1, lastPrunedCursor: 0 },
    };
    const authAdapter = {
      findOne: ({ model }: { model: string }) => {
        sent.push(`read ${model}`);
        return Promise.resolve(states[model] ?? null);
      },
      findMany: ({ model }: { model: string }) => {
        sent.push(`read ${model}`);
        return Promise.resolve([
          { topic: 'a', sequence: 1, cursor: 1, kind: 'said', payload: {}, at: new Date() },
        ]);
      },
      create: ({ model }: { model: string }) => {
        sent.push(`write ${model}`);
        return Promise.resolve({});
      },
    } as unknown as DBAdapter;
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { createEventFeed } = await import('./event-feed.repository');
    const feed = createEventFeed({
      storeTransactions: {
        dialect: 'sqlite',
        runningTransaction: () => ({
          execute: () => {
            sent.push('write');
            return Promise.resolve();
          },
        }),
      },
      storeLocks: {
        lock: (key) => {
          sent.push(`lock ${key}`);
          return Promise.resolve();
        },
      },
      authAdapter,
      transactionRunner: { run: (work) => work(undefined) },
    });
    await feed.append(said('a', 'one'));
    expect(sent).toEqual([
      'lock event-feed',
      'write',
      'write',
      'read feed_topic',
      'read feed_cursor',
      'write event',
    ]);
    sent.length = 0;
    await feed.prune(new Date());
    expect(sent).toEqual(['lock event-feed', 'read event', 'write', 'write', 'write']);
  });
});

describe.each(dialects.filter((dialect) => dialect === 'postgres'))(
  '[p30] two appends at once on %s',
  (dialect) => {
    /** Resolves once a statement of this database waits for a lock another transaction holds. */
    async function waitForLockWait(store: Awaited<ReturnType<typeof openFeed>>) {
      const { transactions } = store;
      if (transactions.dialect !== 'postgres') throw new Error('PostgreSQL only');
      for (let tries = 0; tries < 200; tries += 1) {
        const { rows } = await transactions.database.execute<{ waiting: number }>(
          sql`select count(*)::int as waiting from pg_stat_activity
          where datname = current_database() and wait_event_type = 'Lock'`,
        );
        if ((rows[0]?.waiting ?? 0) > 0) return;
        await Bun.sleep(25);
      }
      throw new Error('no statement came to wait for a lock');
    }

    test.each([
      ['one topic', 'a'],
      ['two topics', 'b'],
    ])(
      'to %s: the second waits for the first to end and gets the higher cursor',
      async (_, second) => {
        const store = await openFeed(dialect);
        const { feed, transactionRunner } = store;
        // Two transactions and the read that watches them.
        await store.openConnections(3);
        const { promise: held, resolve: release } = Promise.withResolvers<undefined>();
        const { promise: appended, resolve: markAppended } = Promise.withResolvers<undefined>();
        const firstRun = transactionRunner.run(async () => {
          await feed.append(said('a', 'first'));
          markAppended(undefined);
          await held;
        });
        await appended;
        let isSecondDone = false;
        const secondRun = transactionRunner
          .run(() => feed.append(said(second, 'second')))
          .then(() => {
            isSecondDone = true;
          });
        await waitForLockWait(store);
        expect(isSecondDone).toBe(false);
        release(undefined);
        await Promise.all([firstRun, secondRun]);
        const read = await feed.allEvents({ cursor: 0 });
        expect(
          read.outcome === 'events' && read.events.map(({ cursor, payload }) => [cursor, payload]),
        ).toEqual([
          [1, { word: 'first' }],
          [2, { word: 'second' }],
        ]);
      },
    );
  },
);
