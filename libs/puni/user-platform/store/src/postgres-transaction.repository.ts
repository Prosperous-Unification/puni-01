import { AsyncLocalStorage } from 'node:async_hooks';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool, type PoolClient } from 'pg';
import { PuniTransactionNotCommitted, PuniWriteRefused } from './failures';
import { PuniRunningTransaction, type PuniStoreTransactions } from './running-transaction';
import { isPlainSelect } from './statement-text';

export interface PuniPostgresDatabase extends Omit<NodePgDatabase, 'transaction'> {
  transaction<T>(work: (transaction: PuniPostgresDatabase) => Promise<T>): Promise<T>;
}

/** `client`, but a statement sent through it passes `assertMaySend` first. */
function guardQueries<Client extends Pool | PoolClient>(
  client: Client,
  assertMaySend: (text: string) => void,
): Client {
  return new Proxy(client, {
    get(target, name) {
      const member: unknown = Reflect.get(target, name);
      if (name !== 'query' || typeof member !== 'function') return member;
      return (statement: string | { readonly text: string }, ...rest: unknown[]): unknown => {
        assertMaySend(typeof statement === 'string' ? statement : statement.text);
        return Reflect.apply(member, target, [statement, ...rest]);
      };
    },
  });
}

/**
 * Transactions overlap here, each on a connection of the pool, and see what others commit between
 * two of their statements: work that must not overlap takes a lock row first. Writes are refused
 * where the SQLite runner refuses them, but for a select that calls a writing function, which
 * `isPlainSelect` takes for a read.
 */
export function createPostgresTransactionRunner({
  url,
}: {
  readonly url: string;
}): PuniStoreTransactions<'postgres', PuniPostgresDatabase> {
  const pool = new Pool({ connectionString: url });
  // A connection that breaks leaves the pool, or fails its transaction's next statement, by itself;
  // an unheard error event, of the pool or of a connection it has lent, ends the process.
  pool.on('error', () => undefined);
  pool.on('connect', (client) => client.on('error', () => undefined));
  const context = new AsyncLocalStorage<PuniRunningTransaction<PuniPostgresDatabase>>();

  const transactionOn = (client: PoolClient) => {
    const database: PuniPostgresDatabase = Object.assign(
      // Once released, the client serves whoever the pool lends it to next.
      drizzle(
        guardQueries(client, (text) => {
          transaction.assertMaySend(text);
        }),
      ),
      {
        transaction: async <T>(work: (nested: PuniPostgresDatabase) => Promise<T>) =>
          (PuniRunningTransaction.current(context) ?? transaction).nest(work),
      },
    );
    const transaction = new PuniRunningTransaction({
      dialect: 'postgres',
      context,
      database,
      execute: (statement) => database.execute(statement),
      send: (text) => client.query(text),
    });
    return transaction;
  };

  const transact = async <T>(
    work: (transaction: PuniPostgresDatabase) => Promise<T>,
  ): Promise<T> => {
    const client = await pool.connect();
    try {
      await client.query('begin');
      const value = await transactionOn(client).perform(work);
      const { command } = await client.query('commit');
      // PostgreSQL answers so, and not with an error, when a statement of the transaction failed.
      if (command !== 'COMMIT') {
        throw new PuniTransactionNotCommitted({ details: { answer: command } });
      }
      client.release();
      return value;
    } catch (failure) {
      const [rollback] = await Promise.allSettled([client.query('rollback')]);
      client.release(rollback.status === 'rejected');
      throw failure;
    }
  };

  const run = async <T>(work: (transaction: PuniPostgresDatabase) => Promise<T>): Promise<T> =>
    PuniRunningTransaction.current(context)?.nest(work) ?? transact(work);

  // Such a write would commit by itself, or wait for the very transaction it is sent from.
  const guardedPool = guardQueries(pool, (text) => {
    if (isPlainSelect(text) || PuniRunningTransaction.current(context) === undefined) return;
    throw new PuniWriteRefused({ details: { through: 'database' } });
  });

  return {
    dialect: 'postgres',
    database: Object.assign(drizzle(guardedPool), { transaction: run }),
    run,
    runningTransaction: () => PuniRunningTransaction.current(context),
    close: () => pool.end(),
  };
}
