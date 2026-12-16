import { type } from 'arktype';
import { type DBAdapter, generateId } from 'better-auth';
import { type SQL, sql } from 'drizzle-orm';
import type {
  PuniEventFeed,
  PuniFeedRead,
  PuniLockPort,
  PuniTransactionRunner,
} from '@puni-monorepo/user-platform-ports';
import { PuniAppendOutsideTransaction, PuniStoredRowMissing } from './failures';
import { storedTableOf } from './repositories/stored-table';
import * as postgresTables from './tables/postgres';
import * as sqliteTables from './tables/sqlite';

const feedLock = 'event-feed';
const allTopics = 'all-topics';
const tooOld: PuniFeedRead = { outcome: 'resume-too-old' };

const eventRow = type({
  '+': 'delete',
  topic: 'string',
  sequence: 'number.integer',
  cursor: 'number.integer',
  kind: 'string',
  payload: 'Record<string, unknown>',
  at: 'Date',
});
const topicRow = type({ '+': 'delete', lastSequence: 'number', lastPrunedSequence: 'number' });
const cursorRow = type({ '+': 'delete', lastCursor: 'number', lastPrunedCursor: 'number' });

/**
 * Every append and prune first takes the lock row `event-feed`, held until its transaction ends, so
 * cursors follow the order in which transactions commit over all topics, and a reader past a
 * cursor misses none committed later. A read takes its events before it reads how far pruning
 * went, so a prune between the two answers resume-too-old rather than leaving a gap unseen.
 * event-feed is last in the lock order: a transaction takes every other lock before it appends.
 */
export function createEventFeed({
  storeTransactions,
  storeLocks,
  authAdapter,
  transactionRunner,
}: {
  readonly storeTransactions: {
    readonly dialect: 'sqlite' | 'postgres';
    runningTransaction(): { execute(statement: SQL): Promise<void> } | undefined;
  };
  readonly storeLocks: PuniLockPort;
  readonly authAdapter: DBAdapter;
  readonly transactionRunner: PuniTransactionRunner;
}): PuniEventFeed {
  const tables = storeTransactions.dialect === 'sqlite' ? sqliteTables : postgresTables;
  const { event, feed_topic: topics, feed_cursor: cursors } = tables;
  const events = storedTableOf({ authAdapter, table: 'event', readRow: eventRow });
  const topicStates = storedTableOf({ authAdapter, table: 'feed_topic', readRow: topicRow });
  const cursorStates = storedTableOf({ authAdapter, table: 'feed_cursor', readRow: cursorRow });
  const [topicName, lastSequence, lastPrunedSequence] = [
    topics.topic,
    topics.lastSequence,
    topics.lastPrunedSequence,
  ].map(({ name }) => sql.identifier(name));
  const [lastCursor, lastPrunedCursor] = [cursors.lastCursor, cursors.lastPrunedCursor].map(
    ({ name }) => sql.identifier(name),
  );
  const [eventTopic, eventSequence, eventCursor] = [event.topic, event.sequence, event.cursor].map(
    ({ name }) => sql.identifier(name),
  );

  const prune = async (before: Date): Promise<void> => {
    const transaction = storeTransactions.runningTransaction();
    if (transaction === undefined) return transactionRunner.run(() => prune(before));
    await storeLocks.lock(feedLock);
    const [newest] = await events.listWhere([{ field: 'at', operator: 'lt', value: before }], {
      order: { field: 'cursor', direction: 'desc' },
      limit: 1,
    });
    if (newest === undefined) return;
    // All up to the newest old event goes, so what is left of each topic and of all is a suffix.
    const through = newest.cursor;
    await transaction.execute(
      sql`update ${topics} set ${lastPrunedSequence} = (
          select max(${event}.${eventSequence}) from ${event}
          where ${event}.${eventTopic} = ${topics}.${topicName} and ${event}.${eventCursor} <= ${through})
        where ${topicName} in (select ${eventTopic} from ${event} where ${eventCursor} <= ${through})`,
    );
    await transaction.execute(
      sql`update ${cursors} set ${lastPrunedCursor} = ${through} where id = ${allTopics}`,
    );
    await transaction.execute(sql`delete from ${event} where ${eventCursor} <= ${through}`);
  };

  return {
    async append({ topic, kind, payload }) {
      const transaction = storeTransactions.runningTransaction();
      if (transaction === undefined) throw new PuniAppendOutsideTransaction({ details: { topic } });
      await storeLocks.lock(feedLock);
      await transaction.execute(
        sql`insert into ${topics} (id, ${topicName}, ${lastSequence}) values (${generateId()}, ${topic}, 1)
          on conflict (${topicName}) do update set ${lastSequence} = ${topics}.${lastSequence} + 1`,
      );
      await transaction.execute(
        sql`insert into ${cursors} (id, ${lastCursor}) values (${allTopics}, 1)
          on conflict (id) do update set ${lastCursor} = ${cursors}.${lastCursor} + 1`,
      );
      const topicState = await topicStates.find({ topic });
      const cursorState = await cursorStates.find({ id: allTopics });
      if (topicState === undefined || cursorState === undefined) {
        const missing = topicState === undefined ? 'feed_topic' : 'feed_cursor';
        const key = topicState === undefined ? { topic } : { id: allTopics };
        throw new PuniStoredRowMissing({ details: { table: missing, key } });
      }
      const { lastSequence: sequence } = topicState;
      const { lastCursor: cursor } = cursorState;
      await events.add({
        id: generateId(),
        topic,
        sequence,
        cursor,
        kind,
        payload,
        at: new Date(),
      });
      return sequence;
    },
    async topicEvents(topic, after) {
      const read = await events.listWhere(
        [
          { field: 'topic', value: topic },
          { field: 'sequence', operator: 'gt', value: after.sequence },
        ],
        { order: { field: 'sequence', direction: 'asc' } },
      );
      const pruned = (await topicStates.find({ topic }))?.lastPrunedSequence ?? 0;
      return after.sequence < pruned ? tooOld : { outcome: 'events', events: read };
    },
    async allEvents(after) {
      const read = await events.listWhere(
        [{ field: 'cursor', operator: 'gt', value: after.cursor }],
        { order: { field: 'cursor', direction: 'asc' } },
      );
      const pruned = (await cursorStates.find({ id: allTopics }))?.lastPrunedCursor ?? 0;
      return after.cursor < pruned ? tooOld : { outcome: 'events', events: read };
    },
    lastCursor: async () => (await cursorStates.find({ id: allTopics }))?.lastCursor ?? 0,
    prune,
  };
}
