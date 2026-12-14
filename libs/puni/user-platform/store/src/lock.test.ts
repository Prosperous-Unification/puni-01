import { describe, expect, test } from 'bun:test';
import { rejects } from 'node:assert/strict';

/** PostgreSQL too where a database the tests may empty is given, as in the gate's postgres part. */
const dialects =
  process.env['PUNI_TEST_POSTGRES_URL'] === undefined
    ? (['sqlite'] as const)
    : (['sqlite', 'postgres'] as const);

/** A store with a connection open for each of three concurrent transactions. */
async function openStore(dialect: 'sqlite' | 'postgres') {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { openTestStore } = await import('./stores.test-host');
  const store = await openTestStore(dialect);
  await store.openConnections(3);
  return store;
}

describe.each(dialects)('[p10] the lock rows of a store: %s', (dialect) => {
  test('two concurrent callers of one key take it one after the other, its row new or not', async () => {
    const { run, locks } = await openStore(dialect);
    for (const round of ['new', 'existing']) {
      const steps: string[] = [];
      const hold = (caller: string) =>
        run(async () => {
          await locks.lock('session-1');
          steps.push(caller);
          await Bun.sleep(20);
          steps.push(caller);
        });
      await Promise.all([hold('a'), hold('b')]);
      const [first = ''] = steps;
      const second = first === 'a' ? 'b' : 'a';
      expect([round, steps]).toEqual([round, [first, first, second, second]]);
    }
  });

  test('the second caller reads what the first wrote under the lock', async () => {
    const { run, locks, notes } = await openStore(dialect);
    const addNext = () =>
      run(async (transaction) => {
        await locks.lock('count');
        const taken = await transaction.ids();
        await Bun.sleep(5);
        await transaction.add(String(taken.length + 1));
      });
    await Promise.all([addNext(), addNext(), addNext()]);
    expect(await notes.ids()).toEqual(['1', '2', '3']);
  });

  test('a transaction that fails gives the lock up, and one may take it twice', async () => {
    const { run, locks } = await openStore(dialect);
    const failure = new Error('the work failed');
    const failing = run(async () => {
      await locks.lock('session-1');
      await run(() => locks.lock('session-1'));
      await Bun.sleep(5);
      throw failure;
    });
    const next = run(() => locks.lock('session-1'));
    await rejects(failing, failure);
    await next;
  });

  test('a lock outside a transaction is refused, naming its key', async () => {
    const { locks } = await openStore(dialect);
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { PuniLockOutsideTransaction } = await import('./failures');
    await rejects(
      locks.lock('session-1'),
      (refusal: Error) =>
        refusal instanceof PuniLockOutsideTransaction && refusal.message.includes('session-1'),
    );
  });
});
