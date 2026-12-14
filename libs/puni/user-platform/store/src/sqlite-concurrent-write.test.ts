import { describe, expect, test } from 'bun:test';
import { sql } from 'drizzle-orm';

const add = (id: string) => sql`insert into note (id) values (${id})`;

describe('[p10] a SQLite write outside any transaction, while one awaits', () => {
  test.each([
    ['of the same store', 'run', 'same'],
    ['that returns its rows', 'all', 'same'],
    ['of another store of the file', 'run', 'other'],
  ] as const)('%s waits without blocking, and both commit', async (_name, method, from) => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { createStorePath, openSqliteTransactions } = await import('./stores.test-host');
    const file = createStorePath();
    const { database, run } = openSqliteTransactions(file);
    await database.run(sql`create table note (id text primary key)`);
    const writer = from === 'same' ? database : openSqliteTransactions(file).database;

    const steps: string[] = [];
    let ticks = 0;
    const timer = setInterval(() => {
      ticks += 1;
    }, 1);
    const began = Promise.withResolvers<undefined>();
    const transaction = run(async (inner) => {
      await inner.run(add('first in transaction'));
      began.resolve(undefined);
      const ticksBefore = ticks;
      // Far below the busy timeout: a blocked thread would let no timer fire until the write fails.
      while (ticks < ticksBefore + 10) await Bun.sleep(1);
      await inner.run(add('last in transaction'));
      steps.push('transaction');
    });
    await began.promise;
    const outer = writer[method](sql`${add('outside')} returning id`)
      .execute()
      .then(() => steps.push('outside'));
    expect(await writer.values(sql`select id from note`)).toEqual([]);
    await Promise.all([transaction, outer]);
    clearInterval(timer);

    expect(steps).toEqual(['transaction', 'outside']);
    expect(await database.values(sql`select id from note order by id`)).toEqual([
      ['first in transaction'],
      ['last in transaction'],
      ['outside'],
    ]);
  });

  test('a write that fails does not hold up the next', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { openSqliteTransactions } = await import('./stores.test-host');
    const { database } = openSqliteTransactions();
    await database.run(sql`create table note (id text primary key)`);
    const writes = ['a', 'a', 'b'].map((id) => database.run(add(id)).execute());
    const outcomes = await Promise.allSettled(writes);
    expect(outcomes.map(({ status }) => status)).toEqual(['fulfilled', 'rejected', 'fulfilled']);
  });
});
