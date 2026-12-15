import { AsyncLocalStorage } from 'node:async_hooks';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool, type PoolClient } from 'pg';
import { describeCause } from '@puni-monorepo/shared-failures';
import { PuniStoreUnconnected, PuniTransactionNotCommitted } from './failures';
import { PuniRunningTransaction, type PuniStoreTransactions } from './running-transaction';

export interface PuniPostgresDatabase extends Omit<NodePgDatabase, 'transaction'> {
  transaction<T>(work: (transaction: PuniPostgresDatabase) => Promise<T>): Promise<T>;
}

type ConnectCallback = (
  failure: Error | undefined,
  client: PoolClient | undefined,
  done: (release?: boolean | Error) => void,
) => void;

/** Names the failure to get a connection, for `query` too, which connects by a callback. */
class NamingPool extends Pool {
  override connect(): Promise<PoolClient>;
  override connect(callback: ConnectCallback): void;
  override connect(callback?: ConnectCallback): Promise<PoolClient> | undefined {
    const nameFailure = (cause: unknown) =>
      new PuniStoreUnconnected({ details: { reason: describeCause(cause) }, cause });
    if (callback === undefined) {
      return super.connect().catch((cause: unknown) => {
        throw nameFailure(cause);
      });
    }
    super.connect((failure, client, done) => {
      callback(failure && nameFailure(failure), client, done);
    });
    return undefined;
  }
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
 * Transactions overlap on pool connections, seeing commits between statements; exclusive work locks
 * a row first. Refuses as the SQLite runner does, but a select calling a writing function
 * (`isPlainSelect`: a read): a `database` read inside would await a second connection others hold
 * awaiting it. No connection in `connectionLimitMs` (pool spent, server silent) fails by name.
 */
export function createPostgresTransactionRunner({
  url,
  connectionLimitMs = 10_000,
}: {
  readonly url: string;
  readonly connectionLimitMs?: number;
}): PuniStoreTransactions<'postgres', PuniPostgresDatabase> {
  const pool = new NamingPool({
    connectionString: url,
    connectionTimeoutMillis: connectionLimitMs,
  });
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

  const guardedPool = guardQueries(pool, (text) => {
    PuniRunningTransaction.assertOutside(context, text);
  });

  return {
    dialect: 'postgres',
    database: Object.assign(drizzle(guardedPool), { transaction: run }),
    run,
    runningTransaction: () => PuniRunningTransaction.current(context),
    close: () => pool.end(),
  };
}
