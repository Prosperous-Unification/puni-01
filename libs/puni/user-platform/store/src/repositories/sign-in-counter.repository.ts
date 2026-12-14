import { type } from 'arktype';
import { type DBAdapter, getCurrentAdapter } from 'better-auth';
import { sql } from 'drizzle-orm';
import type { PuniSignInCounter } from '@puni-monorepo/user-platform-ports';
import { PuniLockOutsideTransaction } from '../failures';
import type { PuniStoreTransactions } from '../running-transaction';
import { sign_in_counter as postgresCounter } from '../tables/postgres';
import { sign_in_counter as sqliteCounter } from '../tables/sqlite';
import { storedTableOf } from './stored-table';

const counterId = 'sign-ins';
const counterRow = type({ '+': 'delete', value: 'number' });
const endedRow = type({ '+': 'delete', signInsEnded: 'number' });

export function createSignInCounter({
  storeTransactions,
  authAdapter,
}: {
  readonly storeTransactions: Pick<
    PuniStoreTransactions<'sqlite' | 'postgres', unknown>,
    'dialect' | 'runningTransaction'
  >;
  readonly authAdapter: DBAdapter;
}): PuniSignInCounter {
  const counter = storedTableOf({ authAdapter, table: 'sign_in_counter', readRow: counterRow });
  const people = storedTableOf({ authAdapter, table: 'user', readRow: endedRow });
  const table = storeTransactions.dialect === 'sqlite' ? sqliteCounter : postgresCounter;
  const value = sql.identifier(table.value.name);
  // Absent until the first raise.
  const read = async () => (await counter.find({ id: counterId }))?.value ?? 0;
  return {
    read,
    async raise() {
      const transaction = storeTransactions.runningTransaction();
      if (transaction === undefined) {
        throw new PuniLockOutsideTransaction({ details: { key: counterId } });
      }
      await transaction.execute(
        sql`insert into ${table} (id, ${value}) values (${counterId}, 1)
          on conflict (id) do update set ${value} = ${table}.${value} + 1`,
      );
      return read();
    },
    endedOf: async (person) => (await people.find({ id: person }))?.signInsEnded,
    async recordEnd({ person, signInNumber, among, marksVerified }) {
      const adapter = await getCurrentAdapter(authAdapter);
      const changed = await adapter.updateMany({
        model: 'user',
        where: [
          { field: 'id', value: person },
          ...(among === 'never-verified' ? [{ field: 'emailVerified', value: false }] : []),
        ],
        update: { signInsEnded: signInNumber, ...(marksVerified && { emailVerified: true }) },
      });
      return changed === 1 ? 'recorded' : 'unmatched';
    },
  };
}
