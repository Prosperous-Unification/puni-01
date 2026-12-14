import { describe, expect, onTestFinished, test } from 'bun:test';
import { rejects } from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';

const limitMs = 200;

async function openTransactions(url: string) {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { createPostgresTransactionRunner } = await import('./postgres-transaction.repository');
  const transactions = createPostgresTransactionRunner({ url, connectionLimitMs: limitMs });
  onTestFinished(() => transactions.close());
  return transactions;
}

/** Whether a failure is the store's own for a connection, or has it as its cause, as Drizzle's has. */
async function createFailureCheck() {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { PuniStoreUnconnected } = await import('./failures');
  return (failure: Error) =>
    failure instanceof PuniStoreUnconnected || failure.cause instanceof PuniStoreUnconnected;
}

describe('[p10] the connections of the store', () => {
  test('a server that takes the connection and stays silent fails a run and a read by name, within the limit', async () => {
    const isUnconnected = await createFailureCheck();
    let connections = 0;
    const server = Bun.listen({
      hostname: '127.0.0.1',
      port: 0,
      socket: {
        open: () => {
          connections += 1;
        },
        // eslint-disable-next-line id-denylist -- Bun names the handler so
        data: () => undefined,
      },
    });
    onTestFinished(() => {
      server.stop(true);
    });
    const url = new URL(`postgres://nobody@127.0.0.1:${String(server.port)}/store`);
    url.password = randomUUID();
    const { database, run } = await openTransactions(url.href);
    const started = performance.now();
    await Promise.all([
      rejects(
        run(() => Promise.reject(new Error('the work began'))),
        (failure: Error) => isUnconnected(failure) && !failure.message.includes(url.password),
      ),
      rejects(database.execute(sql`select 1`), isUnconnected),
    ]);
    expect(performance.now() - started).toBeLessThan(limitMs * 10);
    expect(connections).toBe(2);
  });
});

const url = process.env['PUNI_TEST_POSTGRES_URL'];

/** Where a database the tests may empty is given, as in the gate's postgres part. */
describe.each(url === undefined ? [] : [url])('[p10] a pool that is used up', (given) => {
  test('fails the next run and read by name within the limit, and then serves again', async () => {
    const isUnconnected = await createFailureCheck();
    const { database, run } = await openTransactions(given);
    const held = Promise.withResolvers<undefined>();
    /** The size node-postgres gives a pool. */
    const size = 10;
    let began = 0;
    const all = Promise.withResolvers<undefined>();
    const holders = Array.from({ length: size }, () =>
      run(async () => {
        began += 1;
        if (began === size) all.resolve(undefined);
        await held.promise;
      }),
    );
    await all.promise;
    await rejects(
      run(() => Promise.resolve()),
      isUnconnected,
    );
    await rejects(database.execute(sql`select 1`), isUnconnected);
    held.resolve(undefined);
    await Promise.all(holders);
    expect(await run(() => Promise.resolve('served'))).toBe('served');
    expect((await database.execute(sql`select 1 as one`)).rows).toEqual([{ one: 1 }]);
  });
});
