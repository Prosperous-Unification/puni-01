import { describe, expect, test } from 'bun:test';
import { rejects } from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import { sql } from 'drizzle-orm';

/** PostgreSQL too where a database the tests may empty is given, as in the gate's postgres part. */
const dialects =
  process.env['PUNI_TEST_POSTGRES_URL'] === undefined
    ? (['sqlite'] as const)
    : (['sqlite', 'postgres'] as const);

async function openStore(dialect: 'sqlite' | 'postgres') {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { openTestStore } = await import('./stores.test-host');
  return openTestStore(dialect);
}

const failure = new Error('the work failed');

async function createRefusalCheck() {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { PuniWriteRefused } = await import('./failures');
  return (refusal: Error) => refusal.cause instanceof PuniWriteRefused;
}

describe.each(dialects)('[p10] the transactions of a store: %s', (dialect) => {
  test('work that resolves commits, and returns its value', async () => {
    const { run, notes } = await openStore(dialect);
    const askOutside = AsyncLocalStorage.snapshot();
    const returned = await run(async (transaction) => {
      await transaction.add('a');
      await Bun.sleep(1);
      await transaction.add('b');
      expect(await transaction.ids()).toEqual(['a', 'b']);
      expect(await askOutside(() => notes.ids())).toEqual([]);
      return 'done';
    });
    expect(returned).toBe('done');
    expect(await notes.ids()).toEqual(['a', 'b']);
  });

  test('an error after an await rolls back every write', async () => {
    const { run, notes } = await openStore(dialect);
    await notes.add('before');
    const work = run(async (transaction) => {
      await transaction.add('a');
      await Bun.sleep(1);
      await transaction.add('b');
      await Bun.sleep(1);
      throw failure;
    });
    await rejects(work, failure);
    expect(await notes.ids()).toEqual(['before']);
  });

  test('the transaction() of the database object, which better-auth calls, does the same', async () => {
    const { notes } = await openStore(dialect);
    await notes.transaction((transaction) => transaction.add('kept'));
    const work = notes.transaction(async (transaction) => {
      await transaction.add('lost');
      await Bun.sleep(1);
      throw failure;
    });
    await rejects(work, failure);
    expect(await notes.ids()).toEqual(['kept']);
  });

  test('a nested transaction that fails rolls back alone, however it is begun', async () => {
    const { run, notes } = await openStore(dialect);
    await run(async (transaction) => {
      await transaction.add('outer');
      const begins = { run, outer: notes.transaction, running: transaction.transaction };
      for (const [name, begin] of Object.entries(begins)) {
        const nested = begin(async (inner) => {
          await inner.add(`${name} lost`);
          await Bun.sleep(1);
          throw failure;
        });
        await rejects(nested, failure);
        await begin((inner) => inner.add(`${name} kept`));
      }
    });
    expect(await notes.ids()).toEqual(['outer', 'outer kept', 'run kept', 'running kept']);
  });

  test('a nested transaction that committed is rolled back with the one around it', async () => {
    const { run, notes } = await openStore(dialect);
    const work = run(async (transaction) => {
      await run(async (nested) => {
        await nested.add('nested');
        await run((innermost) => innermost.add('innermost'));
      });
      expect(await transaction.ids()).toEqual(['innermost', 'nested']);
      throw failure;
    });
    await rejects(work, failure);
    expect(await notes.ids()).toEqual([]);
  });

  test('nested transactions begun side by side do not end each other', async () => {
    const { run, notes } = await openStore(dialect);
    await run(async () => {
      const outcomes = await Promise.allSettled([
        run(async (nested) => {
          await nested.add('lost 1');
          await Bun.sleep(5);
          throw failure;
        }),
        run(async (nested) => {
          await nested.add('kept 1');
          await Bun.sleep(1);
          await nested.add('kept 2');
        }),
      ]);
      expect(outcomes.map(({ status }) => status)).toEqual(['rejected', 'fulfilled']);
    });
    expect(await notes.ids()).toEqual(['kept 1', 'kept 2']);
  });

  test('two concurrent transactions each commit or roll back whole, and see nothing uncommitted', async () => {
    const store = await openStore(dialect);
    const { run, notes } = store;
    await store.openConnections(2);

    const askOutside = AsyncLocalStorage.snapshot();
    const steps: string[] = [];
    const bothWrote = Promise.withResolvers<undefined>();
    const write = (name: string, end: () => void) =>
      run(async (transaction) => {
        await transaction.add(`${name}1`);
        steps.push(name);
        if (steps.length === 2) bothWrote.resolve(undefined);
        // Where transactions take turns, the other cannot write before this one has ended.
        if (dialect === 'postgres') await bothWrote.promise;
        else await Bun.sleep(5);
        expect(await transaction.ids()).toEqual([`${name}1`]);
        expect(await askOutside(() => notes.ids())).toEqual([]);
        await transaction.add(`${name}2`);
        steps.push(name);
        if (steps.length === 3) await Bun.sleep(5);
        end();
      });
    const fail = () => {
      throw failure;
    };
    const outcomes = await Promise.allSettled([write('a', fail), write('b', () => undefined)]);
    expect(outcomes.map(({ status }) => status)).toEqual(['rejected', 'fulfilled']);
    expect(await notes.ids()).toEqual(['b1', 'b2']);
    expect(new Set(steps.slice(0, 2)).size).toBe(dialect === 'postgres' ? 2 : 1);
  });

  test("a parent's write or lock beside an open savepoint is refused, and nothing that resolved is lost", async () => {
    const { run, notes, locks } = await openStore(dialect);
    const isRefusal = await createRefusalCheck();
    for (const end of ['commits', 'rolls back']) {
      await run(async (transaction) => {
        await transaction.add(`${end}: before`);
        const opened = Promise.withResolvers<undefined>();
        const tried = Promise.withResolvers<undefined>();
        const nested = run(async (inner) => {
          await inner.add(`${end}: nested`);
          opened.resolve(undefined);
          await tried.promise;
          if (end === 'rolls back') throw failure;
        });
        await opened.promise;
        await rejects(transaction.add(`${end}: beside`), isRefusal);
        await rejects(transaction.send(sql`with one as (select 1) select * from one`), isRefusal);
        await rejects(locks.lock('beside'), isRefusal);
        expect(await transaction.ids()).toContain(`${end}: before`);
        tried.resolve(undefined);
        const [outcome] = await Promise.allSettled([nested]);
        expect(outcome.status).toBe(end === 'commits' ? 'fulfilled' : 'rejected');
        await transaction.add(`${end}: then`);
        await locks.lock('then');
      });
    }
    expect(await notes.ids()).toEqual([
      'commits: before',
      'commits: nested',
      'commits: then',
      'rolls back: before',
      'rolls back: then',
    ]);
  });

  test("a parent's write sent in the same turn as a nested transaction is kept or refused, never lost", async () => {
    const { run, notes } = await openStore(dialect);
    const kept: string[] = [];
    await run(async (transaction) => {
      const add = async (id: string) => {
        await transaction.add(id);
        kept.push(id);
      };
      const nested = () =>
        run(async (inner) => {
          await inner.add('nested');
          throw failure;
        });
      await Promise.allSettled([add('1'), nested(), add('2'), nested().catch(() => add('3'))]);
      await add('4');
    });
    expect(kept).toContain('4');
    expect(await notes.ids()).toEqual(kept.toSorted());
  });

  test("nested work writes through its parent's handle, and that write shares the savepoint's fate", async () => {
    const { run, notes, locks } = await openStore(dialect);
    await run(async (transaction) => {
      await run(async () => {
        await transaction.add('kept');
        await locks.lock('nested');
        await rejects(
          run(async () => {
            await transaction.add('lost');
            throw failure;
          }),
          failure,
        );
        await transaction.add('kept too');
      });
    });
    expect(await notes.ids()).toEqual(['kept', 'kept too']);
  });

  test('a write through the outer handle from inside a transaction is refused, nested or not', async () => {
    const { run, notes } = await openStore(dialect);
    const isRefusal = await createRefusalCheck();
    const askOutside = AsyncLocalStorage.snapshot();
    const write = async (name: string) => {
      await rejects(notes.add(name), isRefusal);
      await rejects(notes.send(sql`with one as (select 1) select * from one`), isRefusal);
      expect(await askOutside(() => notes.ids())).toEqual([]);
    };
    await run(async (transaction) => {
      await write('outer');
      await run(() => write('nested'));
      await transaction.add('inner');
    });
    await notes.add('after');
    expect(await notes.ids()).toEqual(['after', 'inner']);
  });

  test('a read through the outer handle from inside a transaction is refused by name, nested or not', async () => {
    const { run, notes } = await openStore(dialect);
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { PuniReadRefused } = await import('./failures');
    const refuseRead = () =>
      rejects(notes.ids(), (refusal: Error) => refusal.cause instanceof PuniReadRefused);
    await run(async (transaction) => {
      await transaction.add('a');
      await refuseRead();
      await run(refuseRead);
      await notes.transaction(refuseRead);
      await refuseRead();
      expect(await transaction.ids()).toEqual(['a']);
    });
    expect(await notes.ids()).toEqual(['a']);
  });

  test('while a transaction is open, a read from outside it is answered, and one left over from it after its end', async () => {
    const { run, notes } = await openStore(dialect);
    await notes.add('before');
    const wrote = Promise.withResolvers<undefined>();
    const answered = Promise.withResolvers<undefined>();
    const ended = Promise.withResolvers<undefined>();
    const late: Promise<readonly string[]>[] = [];
    const running = run(async (transaction) => {
      await transaction.add('inside');
      late.push(ended.promise.then(() => notes.ids()));
      wrote.resolve(undefined);
      await answered.promise;
    });
    await wrote.promise;
    expect(await notes.ids()).toEqual(['before']);
    answered.resolve(undefined);
    await running;
    ended.resolve(undefined);
    expect(await Promise.all(late)).toEqual([['before', 'inside']]);
  });

  test('work that leaves a nested transaction running is rolled back whole', async () => {
    const { run, notes } = await openStore(dialect);
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { PuniNestedTransactionOpen, PuniTransactionEnded } = await import('./failures');
    await run(async (transaction) => {
      const left = Promise.withResolvers<undefined>();
      const wrote = Promise.withResolvers<undefined>();
      const innermost: Promise<void>[] = [];
      const nested = run(async () => {
        innermost.push(
          run(async (inner) => {
            await inner.add('half');
            wrote.resolve(undefined);
            await left.promise;
          }),
        );
        await wrote.promise;
      });
      await rejects(nested, PuniNestedTransactionOpen);
      left.resolve(undefined);
      await rejects(Promise.all(innermost), PuniTransactionEnded);
      await transaction.add('after');
    });
    expect(await notes.ids()).toEqual(['after']);
  });

  test('work that hides a failed write never resolves without its other writes', async () => {
    const { run, notes } = await openStore(dialect);
    const [outcome] = await Promise.allSettled([
      run(async (transaction) => {
        await transaction.add('a');
        await Promise.allSettled([transaction.add('a')]);
      }),
    ]);
    expect(await notes.ids()).toEqual(outcome.status === 'fulfilled' ? ['a'] : []);
  });

  test('nor do they where a savepoint of the same name was rolled back before them', async () => {
    const { run, notes } = await openStore(dialect);
    const nested = () => Promise.allSettled([run(() => Promise.reject(failure))]);
    const [outcome] = await Promise.allSettled([
      run(async (transaction) => {
        await nested();
        await transaction.add('a');
        await Promise.allSettled([transaction.add('a')]);
        await nested();
      }),
    ]);
    expect(await notes.ids()).toEqual(outcome.status === 'fulfilled' ? ['a'] : []);
  });

  test('a nested transaction that hides a failed write leaves the one around it usable', async () => {
    const { run, notes } = await openStore(dialect);
    await run(async (transaction) => {
      await transaction.add('before');
      const nested = run(async (inner) => {
        await inner.add('nested');
        await Promise.allSettled([inner.add('nested')]);
      });
      await Promise.allSettled([nested]);
      await transaction.add('after');
    });
    // PostgreSQL rolls back a savepoint with a failed statement in it, and SQLite that statement.
    const kept = dialect === 'postgres' ? ['after', 'before'] : ['after', 'before', 'nested'];
    expect(await notes.ids()).toEqual(kept);
  });

  test('a statement sent through a transaction that has ended is refused', async () => {
    const { run, notes } = await openStore(dialect);
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { PuniTransactionEnded } = await import('./failures');
    const ended = await run((transaction) => Promise.resolve(transaction));
    await rejects(
      ended.add('late'),
      (refusal: Error) => refusal.cause instanceof PuniTransactionEnded,
    );
    expect(await notes.ids()).toEqual([]);
  });

  test('work left over from a nested transaction that has ended reads, writes, locks and begins nothing', async () => {
    const { run, notes, locks } = await openStore(dialect);
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { PuniTransactionEnded } = await import('./failures');
    const isEnd = (refusal: Error) =>
      refusal instanceof PuniTransactionEnded || refusal.cause instanceof PuniTransactionEnded;
    for (const end of ['commits', 'rolls back']) {
      await run(async (transaction) => {
        const ended = Promise.withResolvers<undefined>();
        const late: Promise<void>[] = [];
        const nested = run((inner) => {
          const attempts = {
            nested: () => inner.add(`${end}: nested handle`),
            parent: () => transaction.add(`${end}: parent handle`),
            outer: () => notes.add(`${end}: outer handle`),
            read: () => notes.ids(),
            lock: () => locks.lock('late'),
            begin: () => run((begun) => begun.add(`${end}: begun`)),
          };
          for (const attempt of Object.values(attempts)) {
            late.push(ended.promise.then(() => rejects(attempt, isEnd)));
          }
          return end === 'commits' ? Promise.resolve() : Promise.reject(failure);
        });
        await Promise.allSettled([nested]);
        ended.resolve(undefined);
        await Promise.all(late);
        await transaction.add(`${end}: then`);
      });
    }
    expect(await notes.ids()).toEqual(['commits: then', 'rolls back: then']);
  });
});

const postgres = dialects.filter((dialect) => dialect === 'postgres');

describe.each(postgres)('[p10] the transactions of a store with rows to lock: %s', (dialect) => {
  test('a row lock is refused where a write is', async () => {
    const { run, notes } = await openStore(dialect);
    const isRefusal = await createRefusalCheck();
    const lockRows = sql`select id from puni_auth.note for update`;
    await run(async (transaction) => {
      await rejects(notes.send(lockRows), isRefusal);
      await transaction.send(lockRows);
    });
  });

  test('a connection that breaks fails its transaction, and not the process', async () => {
    const { run, notes } = await openStore(dialect);
    const work = run(async (transaction) => {
      await transaction.add('lost');
      await Promise.allSettled([
        transaction.send(sql`select pg_terminate_backend(pg_backend_pid())`),
      ]);
      await Bun.sleep(20);
      await transaction.add('late');
    });
    await rejects(work);
    expect(await notes.ids()).toEqual([]);
  });
});
