import { describe, expect, test } from 'bun:test';
import { rejects } from 'node:assert/strict';

const url = process.env['PUNI_TEST_POSTGRES_URL'];
/** PostgreSQL too where a database the tests may empty is given, as in the gate's postgres part. */
const dialects = url === undefined ? (['sqlite'] as const) : (['sqlite', 'postgres'] as const);

async function openStore(dialect: 'sqlite' | 'postgres') {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { openTestStore, readRawRows } = await import('./index');
  const store = await openTestStore(dialect);
  return { store, readRawRows };
}

describe.each(dialects)('[p10] the raw rows of a test store: %s', (dialect) => {
  test('are the columns asked for, in every row, as they were stored past the adapter', async () => {
    const { store, readRawRows } = await openStore(dialect);
    try {
      const adapter = store.betterAuthDatabase({});
      const now = new Date();
      for (const identifier of ['first', 'second']) {
        await adapter.create({
          model: 'verification',
          // eslint-disable-next-line id-denylist -- better-auth's adapter names the row so
          data: { identifier, value: `{"of":"${identifier}"}`, expiresAt: now },
        });
      }
      const rows = await readRawRows(store, 'verification', ['identifier', 'value']);
      expect(
        [...rows].sort((one, other) =>
          String(one['identifier']).localeCompare(String(other['identifier'])),
        ),
      ).toEqual([
        { identifier: 'first', value: '{"of":"first"}' },
        { identifier: 'second', value: '{"of":"second"}' },
      ]);
      expect(await readRawRows(store, 'lock_row', ['id'])).toEqual([]);
    } finally {
      await store.close();
    }
  });

  test('are refused where a column is not in the table', async () => {
    const { store, readRawRows } = await openStore(dialect);
    try {
      await rejects(readRawRows(store, 'verification', ['value', 'secret']), /column "?secret/);
    } finally {
      await store.close();
    }
  });
});
