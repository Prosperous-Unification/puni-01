import { describe, expect, test } from 'bun:test';
import { rejects } from 'node:assert/strict';
import { betterAuth, type BetterAuthOptions } from 'better-auth';

/** PostgreSQL too where a database the tests may empty is given, as in the gate's postgres part. */
const dialects =
  process.env['PUNI_TEST_POSTGRES_URL'] === undefined
    ? (['sqlite'] as const)
    : (['sqlite', 'postgres'] as const);

const failure = new Error('the work failed');

/** A store under a better-auth whose hook after the commit notes each person it is told of. */
async function openStore(dialect: 'sqlite' | 'postgres') {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const storeHost = await import('./repositories/composed-store.test-host');
  const { openComposedStore, testSchemaOptions } = storeHost;
  const { authAdapter, people, transactionRunner } = await openComposedStore(dialect);
  const told: string[] = [];
  const auth = betterAuth({
    ...testSchemaOptions,
    database: () => authAdapter,
    secret: crypto.randomUUID(),
    baseURL: 'https://auth.example',
    databaseHooks: {
      user: {
        create: {
          after: async ({ name, email }) => {
            const isStored = (await people.byEmail(email)) !== undefined;
            told.push(isStored ? name : `${name}, who is not there`);
          },
        },
      },
    },
  } satisfies BetterAuthOptions);
  const { internalAdapter } = await auth.$context;
  return {
    told,
    run: (work: () => Promise<void>) => transactionRunner.run(work),
    add: async (name: string): Promise<void> => {
      await internalAdapter.createUser(
        { name, email: `${name}@people.example`, emailVerified: true },
        { method: 'email-password' },
      );
    },
  };
}

type Store = Awaited<ReturnType<typeof openStore>>;

/** A run that adds `name`, does `more` and then fails, which its caller gets over. */
async function failAfter({ run, add }: Store, name: string, more = () => Promise.resolve()) {
  const failing = run(async () => {
    await add(name);
    await more();
    throw failure;
  });
  await rejects(failing, failure);
}

describe.each(dialects)('[p10] what better-auth does after a commit: %s', (dialect) => {
  test('is left out for a nested run that rolled back, also two runs deep', async () => {
    const store = await openStore(dialect);
    const { run, add, told } = store;
    await run(async () => {
      await add('first');
      await failAfter(store, 'lost');
      await failAfter(store, 'lost-around', () => run(() => add('lost-within')));
      await run(async () => {
        await add('kept-around');
        await failAfter(store, 'lost-deep');
      });
      expect(told).toEqual([]);
    });
    expect(told).toEqual(['first', 'kept-around']);
  });

  test('is done in order after the outermost commit for the runs that succeeded', async () => {
    const { run, add, told } = await openStore(dialect);
    await run(async () => {
      await add('one');
      await run(async () => {
        await add('two');
        await run(() => add('three'));
        await add('four');
      });
      await add('five');
      expect(told).toEqual([]);
    });
    expect(told).toEqual(['one', 'two', 'three', 'four', 'five']);
  });

  test('is done for none where the outermost run rolls back', async () => {
    const store = await openStore(dialect);
    await failAfter(store, 'around', () =>
      store.run(async () => {
        await store.add('nested');
        await store.run(() => store.add('deep'));
      }),
    );
    expect(store.told).toEqual([]);
  });
});

// Hosted qualification range fixture.
