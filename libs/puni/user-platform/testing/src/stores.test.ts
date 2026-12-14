import { describe, expect, onTestFinished, test } from 'bun:test';
import { rejects } from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { dirname } from 'node:path';
import { sql } from 'drizzle-orm';
import { Pool } from 'pg';

const url = process.env['PUNI_TEST_POSTGRES_URL'];
/** PostgreSQL too where a database the tests may empty is given, as in the gate's postgres part. */
const dialects = url === undefined ? (['sqlite'] as const) : (['sqlite', 'postgres'] as const);

async function openStore(dialect: 'sqlite' | 'postgres') {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { openTestStore } = await import('./index');
  return openTestStore(dialect);
}

type TestStore = Awaited<ReturnType<typeof openStore>>;

async function addLockRow({ transactions, locks }: TestStore, key: string): Promise<void> {
  await transactions.run(() => locks.lock(key));
}

async function countLockRows({ transactions }: TestStore): Promise<number> {
  if (transactions.dialect === 'sqlite') {
    const [row] = await transactions.database.values<[number]>(sql`select count(*) from lock_row`);
    return row?.[0] ?? Number.NaN;
  }
  const { rows } = await transactions.database.execute<{ count: number }>(
    sql`select count(*)::int as count from puni_auth.lock_row`,
  );
  return rows[0]?.count ?? Number.NaN;
}

describe.each(dialects)('[p10] the store a test opens: %s', (dialect) => {
  test('is migrated and empty each time, and closed', async () => {
    for (const row of ['first', 'second']) {
      const store = await openStore(dialect);
      expect(store.storeConfig.dialect).toBe(dialect);
      expect(await countLockRows(store)).toBe(0);
      await addLockRow(store, row);
      expect(await countLockRows(store)).toBe(1);
      await store.close();
      await rejects(addLockRow(store, row));
      if (store.storeConfig.dialect === 'sqlite') {
        expect(existsSync(dirname(store.storeConfig.file))).toBe(false);
      }
    }
  });
});

describe('[p10] the connections a test asks for', () => {
  test('are none on SQLite, which sends no read for them', async () => {
    const store = await openStore('sqlite');
    onTestFinished(() => store.close());
    let reads = 0;
    const read = () => Promise.resolve((reads += 1));
    await store.openConnections({ count: 3, read });
    expect(reads).toBe(0);
  });

  test('need the variable that names the PostgreSQL database', async () => {
    delete process.env['PUNI_TEST_POSTGRES_URL'];
    onTestFinished(() => {
      if (url !== undefined) process.env['PUNI_TEST_POSTGRES_URL'] = url;
    });
    await rejects(openStore('postgres'), /PUNI_TEST_POSTGRES_URL/u);
  });
});

describe.each(dialects.filter((dialect) => dialect === 'postgres'))(
  '[p10] the open connections of a pool: %s',
  (dialect) => {
    /** A store and a pool of at most `max` connections that it does not hold, as another process's. */
    async function openPool(max: number) {
      const store = await openStore(dialect);
      const pool = new Pool({ connectionString: url, max });
      onTestFinished(async () => {
        await pool.end();
        await store.close();
      });
      return { store, pool };
    }

    test('are as many as were asked for, of the store and of another process', async () => {
      const { store, pool } = await openPool(5);
      await store.openConnections({ count: 5, read: () => pool.query('select 1') });
      expect(pool.totalCount).toBe(5);

      await store.openConnections({ count: 4, read: () => countLockRows(store) });
      const { rows } = await pool.query<{ open: number }>(
        `select count(*)::int as open from pg_stat_activity
         where datname = current_database() and query like '%puni_auth.lock_row'`,
      );
      expect(rows[0]?.open).toBe(4);
    });

    test('are opened also where the first reads share one', async () => {
      const { store, pool } = await openPool(5);
      let reads = 0;
      const read = async () => {
        reads += 1;
        // The first round's reads take turns, as requests that reach a server one by one.
        if (reads <= 3) await Bun.sleep(reads * 20);
        await pool.query('select 1');
      };
      await store.openConnections({ count: 3, read });
      expect(pool.totalCount).toBe(3);
    });

    test('are refused, naming both numbers, where the pool holds fewer or nothing is read', async () => {
      const { store, pool } = await openPool(2);
      const short = store.openConnections({ count: 3, read: () => pool.query('select 1') });
      await rejects(short, /asked for 3 .* through 2/u);
      const unread = store.openConnections({ count: 1, read: () => Promise.resolve() });
      await rejects(unread, /asked for 1 .* through 0/u);
    });
  },
);
