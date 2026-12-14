import { describe, expect, test } from 'bun:test';
import { rejects } from 'node:assert/strict';

/** PostgreSQL too where a database the tests may empty is given, as in the gate's postgres part. */
const dialects =
  process.env['PUNI_TEST_POSTGRES_URL'] === undefined
    ? (['sqlite'] as const)
    : (['sqlite', 'postgres'] as const);

const ada = { id: 'ada', name: 'Ada', email: 'ada@people.example', emailVerified: false };
const bob = { id: 'bob', name: 'Bob', email: 'bob@people.example', emailVerified: true };

/** A store that knows two people, only the second of them verified. */
async function openStore(dialect: 'sqlite' | 'postgres') {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { openComposedStore } = await import('./composed-store.test-host');
  const store = await openComposedStore(dialect);
  for (const person of [ada, bob]) await store.people.add(person);
  return store;
}

describe.each(dialects)('[p10] the sign-in counter: %s', (dialect) => {
  test('counts from 0, and a raise is seen only once it commits', async () => {
    const { signInCounter, transactionRunner } = await openStore(dialect);
    expect(await signInCounter.read()).toBe(0);
    expect(await transactionRunner.run(() => signInCounter.raise())).toBe(1);
    const failure = new Error('the work failed');
    const failing = transactionRunner.run(async () => {
      expect(await signInCounter.raise()).toBe(2);
      throw failure;
    });
    await rejects(failing, failure);
    expect(await signInCounter.read()).toBe(1);
  });

  test('gives each of two raises at once a number of its own, and none outside a transaction', async () => {
    const { signInCounter, transactionRunner, openConnections } = await openStore(dialect);
    await openConnections(2);
    const raise = () =>
      transactionRunner.run(async () => {
        const raised = await signInCounter.raise();
        await Bun.sleep(20);
        return raised;
      });
    expect((await Promise.all([raise(), raise()])).sort()).toEqual([1, 2]);
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { PuniLockOutsideTransaction } = await import('../failures');
    await rejects(signInCounter.raise(), PuniLockOutsideTransaction);
  });

  test('is written on a person, or on none where the address is verified and may not be', async () => {
    const { signInCounter, people } = await openStore(dialect);
    expect(await signInCounter.endedOf('ada')).toBe(0);
    expect(await signInCounter.endedOf('nobody')).toBeUndefined();
    const end = { signInNumber: 3, among: 'never-verified', marksVerified: false } as const;
    expect(await signInCounter.recordEnd({ ...end, person: 'bob' })).toBe('unmatched');
    expect(await signInCounter.endedOf('bob')).toBe(0);
    expect(await signInCounter.recordEnd({ ...end, person: 'bob', among: 'everyone' })).toBe(
      'recorded',
    );
    expect(await signInCounter.endedOf('bob')).toBe(3);

    expect(await signInCounter.recordEnd({ ...end, person: 'ada' })).toBe('recorded');
    expect((await people.byId('ada'))?.emailVerified).toBe(false);
    expect(await signInCounter.recordEnd({ ...end, person: 'ada', marksVerified: true })).toBe(
      'recorded',
    );
    expect((await people.byId('ada'))?.emailVerified).toBe(true);
  });
});

describe.each(dialects)('[p10] the ways in of a person: %s', (dialect) => {
  test('are listed by kind and removed by id, and those of another person stay', async () => {
    const { waysIn, linkIntents, authAdapter } = await openStore(dialect);
    const at = new Date('2026-12-14T06:00:00Z');
    const add = async (model: string, row: Readonly<Record<string, unknown>>) => {
      // eslint-disable-next-line id-denylist -- better-auth's adapter names the row so
      await authAdapter.create({ model, data: { ...row }, forceAllowId: true });
    };
    const times = { createdAt: at, updatedAt: at };
    for (const person of ['ada', 'bob']) {
      const of = { userId: person, ...times };
      await add('account', { ...of, id: `${person}-1`, providerId: 'google', accountId: person });
      await add('session', { ...of, id: `${person}-2`, token: person, expiresAt: at });
      await add('passkey', {
        ...of,
        id: `${person}-3`,
        publicKey: 'key',
        credentialID: person,
        counter: 0,
        deviceType: 'singleDevice',
        backedUp: false,
      });
      await linkIntents.add({
        id: `${person}-4`,
        person,
        connection: 'connection-1',
        createdAt: at,
        expiresAt: at,
      });
    }
    const listOf = (person: string) => ({
      accounts: [{ id: `${person}-1`, provider: 'google' }],
      sessions: [`${person}-2`],
      passkeys: [`${person}-3`],
      linkIntents: [`${person}-4`],
    });
    expect(await waysIn.ofPerson('ada')).toEqual(listOf('ada'));

    await waysIn.remove('accounts', []);
    expect(await waysIn.ofPerson('ada')).toEqual(listOf('ada'));
    await waysIn.remove('accounts', ['ada-1']);
    await waysIn.remove('sessions', ['ada-2']);
    await waysIn.remove('passkeys', ['ada-3']);
    await waysIn.removeLinkIntentsOf('ada');
    const none = { accounts: [], sessions: [], passkeys: [], linkIntents: [] };
    expect(await waysIn.ofPerson('ada')).toEqual(none);
    expect(await waysIn.ofPerson('bob')).toEqual(listOf('bob'));
  });
});
