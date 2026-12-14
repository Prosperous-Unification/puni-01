import { describe, expect, test } from 'bun:test';
import { rejects } from 'node:assert/strict';
import {
  betterAuth,
  type BetterAuthOptions,
  type DBAdapter,
  type DBTransactionAdapter,
  getCurrentAdapter,
} from 'better-auth';

/** PostgreSQL too where a database the tests may empty is given, as in the gate's postgres part. */
const dialects =
  process.env['PUNI_TEST_POSTGRES_URL'] === undefined
    ? (['sqlite'] as const)
    : (['sqlite', 'postgres'] as const);

const failure = new Error('the work failed');

async function openStore(
  dialect: 'sqlite' | 'postgres',
  wrapAdapter?: (adapter: DBAdapter) => DBAdapter,
) {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { openComposedStore } = await import('./repositories/composed-store.test-host');
  const store = await openComposedStore(dialect, wrapAdapter);
  const { authAdapter, transactionRunner, organizations, agents, locks, readRaw } = store;
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const runner = await import('./repositories/transaction-runner.repository');
  const runWithTransaction = runner.loadRunWithTransaction();
  return {
    ...store,
    /** The two ways a transaction begins: by the port, and by better-auth itself. */
    begins: {
      port: (work: () => Promise<void>) => transactionRunner.run(work),
      'better-auth': (work: () => Promise<void>) => runWithTransaction(authAdapter, work),
    },
    addOwnRow: (id: string) =>
      agents.add({ id, kind: 'ai_agent', name: id, organization: 'first', owner: 'ada' }),
    /** By a repository, by better-auth's current adapter and by a lock. */
    writeAllWays: async (id: string): Promise<void> => {
      await organizations.add({ id: `${id} repository`, name: id, slug: `${id} repository` });
      const adapter = await getCurrentAdapter(authAdapter);
      await adapter.create({
        model: 'organization',
        // eslint-disable-next-line id-denylist -- better-auth's adapter names the row so
        data: { name: id, slug: `${id} better-auth`, createdAt: new Date() },
      });
      await locks.lock(`${id} lock`);
    },
    /** What `writeAllWays` left, the lock rows last. */
    readWritten: async (): Promise<readonly unknown[]> => {
      const rows = await authAdapter.findMany<{ id: string }>({ model: 'lock_row' });
      return [...(await readRaw('organization', 'slug')), ...rows.map(({ id }) => id).toSorted()];
    },
  };
}

const writtenBy = (id: string) => [`${id} better-auth`, `${id} repository`, `${id} lock`];

describe.each(dialects)("[p10] better-auth's transactions and the store's: %s", (dialect) => {
  test('a repository write commits and rolls back with a run the port started', async () => {
    const { transactionRunner, agents, addOwnRow } = await openStore(dialect);
    const returned = await transactionRunner.run(async () => {
      await addOwnRow('kept');
      await Bun.sleep(1);
      expect((await agents.byId('kept'))?.name).toBe('kept');
      return 'done';
    });
    expect(returned).toBe('done');
    expect((await agents.byId('kept'))?.name).toBe('kept');

    const failing = transactionRunner.run(async () => {
      await addOwnRow('lost');
      await Bun.sleep(1);
      throw failure;
    });
    await rejects(failing, failure);
    expect(await agents.byId('lost')).toBeUndefined();
  });

  test.each(['port', 'better-auth'] as const)(
    "every way to write commits and rolls back together in the %s's transaction",
    async (by) => {
      const { begins, writeAllWays, readWritten } = await openStore(dialect);
      await begins[by](() => writeAllWays('kept'));
      const failing = begins[by](async () => {
        await writeAllWays('lost');
        throw failure;
      });
      await rejects(failing, failure);
      expect(await readWritten()).toEqual(writtenBy('kept'));
    },
  );

  test.each(['port', 'better-auth'] as const)(
    "a run nested in the %s's transaction rolls back alone, and commits with the one around it",
    async (by) => {
      const { begins, transactionRunner, writeAllWays, readWritten } = await openStore(dialect);
      await begins[by](async () => {
        const nested = transactionRunner.run(async () => {
          await writeAllWays('lost');
          throw failure;
        });
        await rejects(nested, failure);
        await transactionRunner.run(() => writeAllWays('kept'));
      });
      const around = begins[by](async () => {
        await transactionRunner.run(() => writeAllWays('undone'));
        throw failure;
      });
      await rejects(around, failure);
      expect(await readWritten()).toEqual(writtenBy('kept'));
    },
  );

  test("a write to an own table rolls back with the adapter's failing transaction", async () => {
    const { authAdapter } = await openStore(dialect);
    const add = (id: string) => async (adapter: DBTransactionAdapter) => {
      await adapter.create({
        model: 'principal',
        // eslint-disable-next-line id-denylist -- better-auth's adapter names the row so
        data: { id, kind: 'ai_agent' },
        forceAllowId: true,
      });
      if (id === 'lost') throw failure;
    };
    await authAdapter.transaction(add('kept'));
    await rejects(authAdapter.transaction(add('lost')), failure);
    const principals = await authAdapter.findMany<{ id: string }>({ model: 'principal' });
    expect(principals.map(({ id }) => id)).toEqual(['kept']);
  });

  test("a sign-up that fails in better-auth's own transaction keeps no repository write", async () => {
    const { authAdapter, people, agents, addOwnRow } = await openStore(dialect);
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { testSchemaOptions } = await import('./repositories/composed-store.test-host');
    const auth = betterAuth({
      ...testSchemaOptions,
      database: () => authAdapter,
      secret: crypto.randomUUID(),
      baseURL: 'https://auth.example',
      emailAndPassword: { enabled: true },
      databaseHooks: {
        user: { create: { before: ({ name }) => addOwnRow(name) } },
        account: {
          create: {
            before: async ({ userId }) => {
              const person = await people.byId(userId);
              if (person?.name === 'lost') throw failure;
            },
          },
        },
      },
    } satisfies BetterAuthOptions);
    const signUp = (name: string) =>
      auth.api.signUpEmail({
        body: { name, email: `${name}@people.example`, password: crypto.randomUUID() },
      });
    await signUp('kept');
    await rejects(signUp('lost'));
    for (const [name, isKept] of [
      ['kept', true],
      ['lost', false],
    ] as const) {
      expect([name, (await people.byEmail(`${name}@people.example`)) !== undefined]).toEqual([
        name,
        isKept,
      ]);
      expect([name, (await agents.byId(name)) !== undefined]).toEqual([name, isKept]);
    }
  });

  test('a run of the port writes through the wrapper of the adapter it is given', async () => {
    const marking = <Adapter extends DBTransactionAdapter>(adapter: Adapter): Adapter => ({
      ...adapter,
      create: (given: Parameters<Adapter['create']>[0]) =>
        adapter.create({
          ...given,
          // eslint-disable-next-line id-denylist -- better-auth's adapter names the row so
          data: { ...given.data, name: `marked ${String(given.data['name'])}` },
        }),
    });
    const wrapAdapter = (adapter: DBAdapter): DBAdapter => ({
      ...marking(adapter),
      transaction: (work) => adapter.transaction((transaction) => work(marking(transaction))),
    });
    const { transactionRunner, organizations, readRaw } = await openStore(dialect, wrapAdapter);
    const add = (id: string) => organizations.add({ id, name: id, slug: id });
    await add('alone');
    await transactionRunner.run(async () => {
      await add('in a run');
      await transactionRunner.run(() => add('nested'));
    });
    expect(await readRaw('organization', 'name')).toEqual([
      'marked alone',
      'marked in a run',
      'marked nested',
    ]);
  });

  test('a write outside a transaction, while one awaits, succeeds after it', async () => {
    const { transactionRunner, organizations, authAdapter, readRaw } = await openStore(dialect);
    const steps: string[] = [];
    const began = Promise.withResolvers<undefined>();
    const running = transactionRunner.run(async () => {
      await organizations.add({ id: 'a', name: 'a', slug: 'a' });
      began.resolve(undefined);
      await Bun.sleep(30);
      await organizations.add({ id: 'b', name: 'b', slug: 'b' });
      steps.push('transaction');
    });
    await began.promise;
    const outside = [
      organizations.add({ id: 'c', name: 'c', slug: 'c' }),
      authAdapter.create({
        model: 'organization',
        // eslint-disable-next-line id-denylist -- better-auth's adapter names the row so
        data: { name: 'd', slug: 'd', createdAt: new Date() },
      }),
    ].map((write) => write.then(() => steps.push('outside')));
    await Promise.all([running, ...outside]);
    expect(await readRaw('organization', 'slug')).toEqual(['a', 'b', 'c', 'd']);
    // PostgreSQL's transactions overlap, so there the writes need not wait.
    const order = ['transaction', 'outside', 'outside'];
    expect(steps).toEqual(dialect === 'sqlite' ? order : order.toReversed());
  });

  test('a run on an adapter that begins no transaction of the store is refused', async () => {
    const { transactions, authAdapter, organizations, readRaw } = await openStore(dialect);
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const runner = await import('./repositories/transaction-runner.repository');
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { PuniAuthAdapterOutsideStore } = await import('./failures');
    const withoutTransactions: DBAdapter = {
      ...authAdapter,
      transaction: (work) => work(authAdapter),
    };
    const transactionRunner = runner.createTransactionRunner({
      storeTransactions: transactions,
      authAdapter: withoutTransactions,
    });
    const work = () => organizations.add({ id: 'a', name: 'a', slug: 'a' });
    await rejects(transactionRunner.run(work), PuniAuthAdapterOutsideStore);
    expect(await readRaw('organization', 'slug')).toEqual([]);
  });

  test('a run begun by work left over from one that has ended is refused', async () => {
    const { transactionRunner, organizations, readRaw } = await openStore(dialect);
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { PuniAuthAdapterOutsideStore } = await import('./failures');
    const ended = Promise.withResolvers<undefined>();
    const late: Promise<void>[] = [];
    await transactionRunner.run(() => {
      const begin = () =>
        transactionRunner.run(() => organizations.add({ id: 'late', name: 'late', slug: 'late' }));
      late.push(ended.promise.then(() => rejects(begin(), PuniAuthAdapterOutsideStore)));
      return Promise.resolve();
    });
    ended.resolve(undefined);
    await Promise.all(late);
    expect(await readRaw('organization', 'slug')).toEqual([]);
  });
});
