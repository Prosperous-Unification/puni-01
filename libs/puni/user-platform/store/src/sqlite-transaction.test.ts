import { describe, expect, test } from 'bun:test';
import { rejects, throws } from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import { symlinkSync } from 'node:fs';
import { sql } from 'drizzle-orm';

async function openTransactions(file?: string) {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { openSqliteTransactions } = await import('./stores.test-host');
  const transactions = openSqliteTransactions(file);
  await transactions.database.run(sql`create table if not exists note (id text primary key)`);
  return transactions;
}

async function createPath() {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { createStorePath } = await import('./stores.test-host');
  return createStorePath();
}

const add = (id: string) => sql`insert into note (id) values (${id})`;
const listIds = sql`select id from note order by id`;
const failure = new Error('the work failed');

describe('[p10] the SQLite transaction runner', () => {
  test('an error after an await rolls back every write, and a nested one its own alone', async () => {
    const { database, run } = await openTransactions();
    await run(async (transaction) => {
      await transaction.run(add('kept'));
      const nested = run(async (inner) => {
        await inner.run(add('nested'));
        await Bun.sleep(1);
        throw failure;
      });
      await rejects(nested, failure);
    });
    const failing = run(async (transaction) => {
      await transaction.run(add('lost'));
      await Bun.sleep(1);
      throw failure;
    });
    await rejects(failing, failure);
    expect(await database.values(listIds)).toEqual([['kept']]);
  });

  test('a second transaction starts only after the first has ended, from another store of the file too', async () => {
    const file = await createPath();
    const { run } = await openTransactions(file);
    const alias = await createPath();
    symlinkSync(file, alias);
    const other = await openTransactions(alias);
    const steps: string[] = [];
    const work = (name: string) => async () => {
      steps.push(`${name} starts`);
      await Bun.sleep(5);
      steps.push(`${name} ends`);
    };
    await Promise.all([run(work('1')), other.run(work('2')), run(work('3'))]);
    expect(steps).toEqual(['1 starts', '1 ends', '2 starts', '2 ends', '3 starts', '3 ends']);
  });

  test('a write through the outer handle from inside a running transaction is refused by name', async () => {
    const file = await createPath();
    const { database, run } = await openTransactions(file);
    const other = await openTransactions(file);
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { PuniWriteRefused } = await import('./failures');
    const isRefusal = (refusal: Error) => refusal.cause instanceof PuniWriteRefused;
    const askOutside = AsyncLocalStorage.snapshot();
    await run(async (transaction) => {
      await rejects(database.run(add('outer')).execute(), isRefusal);
      await rejects(database.all(sql`${add('returning')} returning id`).execute(), isRefusal);
      await rejects(other.database.run(add('other store')).execute(), isRefusal);
      await run(() => rejects(database.run(add('nested')).execute(), isRefusal));
      expect(await askOutside(() => database.values(listIds).execute())).toEqual([]);
      await transaction.run(add('inner'));
    });
    await database.run(add('after'));
    expect(await database.values(listIds)).toEqual([['after'], ['inner']]);
  });

  test('a read from inside a running transaction is refused through every store of the file, by whichever method', async () => {
    const file = await createPath();
    const { database, run } = await openTransactions(file);
    const other = await openTransactions(file);
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { PuniReadRefused } = await import('./failures');
    await run(async () => {
      for (const outer of [database, other.database]) {
        const reads = [
          outer.all(listIds),
          outer.get(listIds),
          outer.values(listIds),
          outer.run(listIds),
        ];
        for (const read of reads) {
          await rejects(
            read.execute(),
            (refusal: Error) => refusal.cause instanceof PuniReadRefused,
          );
        }
      }
    });
  });

  test('a call that outlives the transaction it was made in writes as one outside any', async () => {
    const { database, run } = await openTransactions();
    const { promise: ended, resolve: end } = Promise.withResolvers<undefined>();
    const { outliving } = await run(() =>
      Promise.resolve({
        outliving: ended.then(async () => {
          await database.run(add('a'));
          await run((transaction) => transaction.run(add('b')));
        }),
      }),
    );
    end(undefined);
    await outliving;
    expect(await database.values(listIds)).toEqual([['a'], ['b']]);
  });

  test('a statement that ends the transaction by failing leaves none of its writes', async () => {
    const { database, run } = await openTransactions();
    const work = run(async (transaction) => {
      await transaction.run(add('a'));
      const ending = transaction.run(sql`insert or rollback into note (id) values ('a')`);
      await Promise.allSettled([ending.execute()]);
      await Promise.allSettled([transaction.run(add('b')).execute()]);
    });
    await rejects(work);
    expect(await database.values(listIds)).toEqual([]);
  });

  test('a nested transaction begun after the transaction has ended that way writes nothing', async () => {
    const { database, run } = await openTransactions();
    const work = run(async (transaction) => {
      await transaction.run(add('a'));
      const ending = transaction.run(sql`insert or rollback into note (id) values ('a')`);
      await Promise.allSettled([ending.execute()]);
      await Promise.allSettled([run((nested) => nested.run(add('b')))]);
    });
    await rejects(work);
    expect(await database.values(listIds)).toEqual([]);
  });

  test('a write that begins as a read does, with a common table, waits its turn and is kept', async () => {
    const { database } = await openTransactions();
    await database.run(sql`with given (id) as (select 'a') insert into note select id from given`);
    expect(await database.values(sql`with ids as (${listIds}) select id from ids`)).toEqual([
      ['a'],
    ]);
  });

  test('a write says how many rows it changed, and a read of no row gives none', async () => {
    const { database } = await openTransactions();
    expect(await database.run(sql`insert into note (id) values ('a'), ('b')`)).toMatchObject({
      changes: 2,
    });
    expect(await database.get(sql`select id from note where id = 'none'`)).toBeUndefined();
  });

  test('foreign keys are enforced, as PostgreSQL does', async () => {
    const { database } = await openTransactions();
    await database.run(sql`create table reply (note text references note (id))`);
    await rejects(
      database.run(sql`insert into reply (note) values ('none')`).execute(),
      (refusal: Error) => /FOREIGN KEY/u.test(String(refusal.cause)),
    );
  });

  test.each([
    ['in memory', ':memory:', 'not wal'],
    ['in a missing directory', '/nonexistent/store.sqlite', 'unable to open'],
  ])('a database %s is refused, naming it', async (_name, file, reason) => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { createSqliteTransactionRunner } = await import('./sqlite-transaction.repository');
    throws(
      () => createSqliteTransactionRunner({ file }),
      ({ message }: Error) => message.includes(file) && message.includes(reason),
    );
  });

  test('a closed store is refused by name, and leaves another store of the file open', async () => {
    const file = await createPath();
    const closed = await openTransactions(file);
    const { database } = await openTransactions(file);
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { PuniStoreClosed } = await import('./failures');
    await closed.close();
    await rejects(
      closed.run(() => Promise.resolve()),
      PuniStoreClosed,
    );
    await database.run(add('a'));
    expect(await database.values(listIds)).toEqual([['a']]);
  });
});
