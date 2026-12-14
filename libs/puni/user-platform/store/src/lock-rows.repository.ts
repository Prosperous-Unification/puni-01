import { sql } from 'drizzle-orm';
import type { PuniLockPort } from '@puni-monorepo/user-platform-ports';
import { PuniLockOutsideTransaction } from './failures';
import { lockTables } from './lock-tables';
import type { PuniStoreTransactions } from './running-transaction';

export function createLockRows({
  storeTransactions,
}: {
  readonly storeTransactions: Pick<
    PuniStoreTransactions<'sqlite' | 'postgres', unknown>,
    'dialect' | 'runningTransaction'
  >;
}): PuniLockPort {
  const table = lockTables[storeTransactions.dialect];
  return {
    async lock(key) {
      const transaction = storeTransactions.runningTransaction();
      if (transaction === undefined) throw new PuniLockOutsideTransaction({ details: { key } });
      // The update changes nothing, but holds the row until the transaction ends.
      await transaction.execute(
        sql`insert into ${table} (id) values (${key}) on conflict (id) do update set id = excluded.id`,
      );
    },
  };
}
