import { describe, expect, test } from 'bun:test';
import { rejects } from 'node:assert/strict';

/** PostgreSQL too where a database the tests may empty is given, as in the gate's postgres part. */
const dialects =
  process.env['PUNI_TEST_POSTGRES_URL'] === undefined
    ? (['sqlite'] as const)
    : (['sqlite', 'postgres'] as const);

const at = new Date('2026-12-15T10:00:00Z');
const after = (seconds: number) => new Date(at.getTime() + seconds * 1000);

async function openStore(dialect: 'sqlite' | 'postgres') {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { openComposedStore } = await import('./composed-store.test-host');
  return openComposedStore(dialect);
}

describe.each(dialects)('[p10] the rate counter: %s', (dialect) => {
  test('adds one each time within the window, and starts at one again once it has ended', async () => {
    const { rateCounter } = await openStore(dialect);
    const add = (when: Date, key = 'ip|/sign-in/email') =>
      rateCounter.add({ key, at: when, window: 60 });
    expect(await add(at)).toEqual({ count: 1, windowStart: at });
    expect(await add(after(30))).toEqual({ count: 2, windowStart: at });
    expect(await add(after(59))).toEqual({ count: 3, windowStart: at });
    expect(await add(after(1), 'another')).toEqual({ count: 1, windowStart: after(1) });
    expect(await add(after(60))).toEqual({ count: 1, windowStart: after(60) });
  });

  test('counts each of many requests at once, so none sees the count of another', async () => {
    const { rateCounter, openConnections } = await openStore(dialect);
    await openConnections(8);
    const counts = await Promise.all(
      Array.from({ length: 8 }, () => rateCounter.add({ key: 'raced', at, window: 60 })),
    );
    expect(counts.map(({ count }) => count).sort((a, b) => a - b)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8,
    ]);
  });

  test('removes the counters whose window began before a time, and only those', async () => {
    const { rateCounter, readRaw } = await openStore(dialect);
    await rateCounter.add({ key: 'old', at, window: 60 });
    await rateCounter.add({ key: 'new', at: after(120), window: 60 });
    await rateCounter.removeBefore(after(60));
    expect(await readRaw('rateLimit', 'key')).toEqual(['new']);
  });

  test('refuses to count inside a transaction, whose rollback would take the count back', async () => {
    const { rateCounter, transactionRunner } = await openStore(dialect);
    await rejects(
      transactionRunner.run(() => rateCounter.add({ key: 'inside', at, window: 60 })),
      { message: /rate counter inside was written inside a transaction/u },
    );
  });
});
