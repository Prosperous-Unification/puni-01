import { randomUUID } from 'node:crypto';
import { type } from 'arktype';
import { sql } from 'drizzle-orm';
import type { PuniRateCounter } from '@puni-monorepo/user-platform-ports';
import { PuniCountInsideTransaction, PuniStoredRowRefused } from '../failures';
import type { PuniPostgresDatabase } from '../postgres-transaction.repository';
import type { PuniStoreTransactions } from '../running-transaction';
import type { PuniSqliteDatabase } from '../sqlite-transaction.repository';
import { rateLimit as postgresCounters } from '../tables/postgres';
import { rateLimit as sqliteCounters } from '../tables/sqlite';

const countRow = type({ count: 'number.integer', windowStart: 'number.integer' });

/**
 * Over better-auth's rateLimit table, which auth's limiter fills in place of better-auth's own
 * storage, so `lastRequest` holds when the counter's window began.
 */
export function createRateCounter({
  storeTransactions,
}: {
  readonly storeTransactions:
    | PuniStoreTransactions<'sqlite', PuniSqliteDatabase>
    | PuniStoreTransactions<'postgres', PuniPostgresDatabase>;
}): PuniRateCounter {
  const table = storeTransactions.dialect === 'sqlite' ? sqliteCounters : postgresCounters;
  const id = sql.identifier(table.id.name);
  const key = sql.identifier(table.key.name);
  const count = sql.identifier(table.count.name);
  const windowStart = sql.identifier(table.lastRequest.name);
  // A rollback would take a count back, which a request refused inside a transaction then made.
  const assertOutside = (counter: string) => {
    if (storeTransactions.runningTransaction() !== undefined) {
      throw new PuniCountInsideTransaction({ details: { key: counter } });
    }
  };
  const readCount = (rows: readonly unknown[]) => {
    const row = countRow(rows[0]);
    if (row instanceof type.errors) {
      throw new PuniStoredRowRefused({ details: { table: 'rateLimit', problems: [row.summary] } });
    }
    return { count: row.count, windowStart: new Date(row.windowStart) };
  };
  return {
    async add({ key: counted, at, window }) {
      assertOutside(counted);
      const now = at.getTime();
      const ended = now - window * 1000;
      const isEnded = sql`${table}.${windowStart} <= ${ended}`;
      const upsert = sql`insert into ${table} (${id}, ${key}, ${count}, ${windowStart})
        values (${randomUUID()}, ${counted}, 1, ${now})
        on conflict (${key}) do update set
          ${count} = case when ${isEnded} then 1 else ${table}.${count} + 1 end,
          ${windowStart} = case when ${isEnded} then ${now} else ${table}.${windowStart} end
        returning ${count} as "count", ${windowStart} as "windowStart"`;
      if (storeTransactions.dialect === 'sqlite') {
        const rows = await storeTransactions.database.values<[number, number]>(upsert);
        return readCount(rows.map(([total, began]) => ({ count: total, windowStart: began })));
      }
      const { rows } = await storeTransactions.database.execute(upsert);
      // node-postgres reads a bigint as text, which arktype then refuses as no number.
      return readCount(rows.map((row) => ({ ...row, windowStart: Number(row['windowStart']) })));
    },
    async removeBefore(before) {
      assertOutside('every ended counter');
      const removal = sql`delete from ${table} where ${windowStart} < ${before.getTime()}`;
      await (storeTransactions.dialect === 'sqlite'
        ? storeTransactions.database.run(removal)
        : storeTransactions.database.execute(removal));
    },
  };
}
