import { Database, type SQLQueryBindings } from 'bun:sqlite';
import { AsyncLocalStorage } from 'node:async_hooks';
import { realpathSync } from 'node:fs';
import {
  type AsyncRemoteCallback,
  drizzle,
  type SqliteRemoteDatabase,
} from 'drizzle-orm/sqlite-proxy';
import { describeCause } from '@puni-monorepo/shared-failures';
import { PuniStoreClosed, PuniStoreUnopened, PuniTransactionEnded } from './failures';
import { PuniRunningTransaction, type PuniStoreTransactions } from './running-transaction';
import { createSerialQueue, type PuniSerialQueue } from './serial-queue';
import { isPlainSelect } from './statement-text';

export interface PuniSqliteDatabase extends Omit<SqliteRemoteDatabase, 'batch' | 'transaction'> {
  transaction<T>(work: (transaction: PuniSqliteDatabase) => Promise<T>): Promise<T>;
}

/** What every store of one database file in this process shares. */
interface SharedFile {
  readonly path: string;
  readonly writes: PuniSerialQueue;
  readonly context: AsyncLocalStorage<PuniRunningTransaction<PuniSqliteDatabase>>;
  stores: number;
}

const sharedFiles = new Map<string, SharedFile>();

function shareFile(path: string): SharedFile {
  const shared = sharedFiles.get(path) ?? {
    path,
    writes: createSerialQueue(),
    context: new AsyncLocalStorage(),
    stores: 0,
  };
  shared.stores += 1;
  sharedFiles.set(path, shared);
  return shared;
}

function connect(path: string, options: { readonly create: boolean }): Database {
  const connection = new Database(path, { readwrite: true, ...options });
  // Only another process can hold the file here, and waiting for it blocks this one's thread.
  connection.run('pragma busy_timeout = 5000');
  connection.run('pragma foreign_keys = on');
  return connection;
}

/** Opens the connection reads outside a transaction share; SQLite refuses every write on it. */
function openReader(file: string): Database {
  try {
    const reader = connect(file, { create: true });
    using journal = reader.prepare<{ journal_mode: string }, []>('pragma journal_mode = wal');
    const mode = journal.get()?.journal_mode;
    if (mode !== 'wal') {
      const reason = `its journal mode is ${String(mode)}, not wal, as of a database in memory`;
      throw new PuniStoreUnopened({ details: { file, reason } });
    }
    reader.run('pragma query_only = on');
    return reader;
  } catch (cause) {
    if (cause instanceof PuniStoreUnopened) throw cause;
    throw new PuniStoreUnopened({ details: { file, reason: describeCause(cause) }, cause });
  }
}

type SentStatement = readonly [
  text: string,
  bindings: SQLQueryBindings[],
  method: Parameters<AsyncRemoteCallback>[2],
];

function perform(connection: Database, [text, bindings, method]: SentStatement) {
  using statement = connection.prepare<unknown, SQLQueryBindings[]>(text);
  if (method === 'run') return { rows: [], changes: statement.run(...bindings).changes };
  const rows = statement.values(...bindings);
  if (method !== 'get') return { rows };
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- Drizzle reads no row as undefined, which the type of its callback leaves out
  return { rows: rows[0] as unknown[] };
}

/**
 * Transactions on a SQLite file whose work may await, which Drizzle's `bun:sqlite` driver does not
 * allow. bun:sqlite blocks the thread, so a write that met another connection's write lock would
 * stop the very transaction it waits for. Every write of this process to the file therefore takes
 * its turn in one queue, whichever store sends it: a transaction for all of its work, on a
 * connection of its own, and a write outside one as a transaction of one statement. A plain select
 * outside a transaction does not wait, and sees what is committed; any other statement is taken
 * for a write. From inside a transaction every statement through the store's `database` is refused:
 * a read would miss what the transaction wrote, and a write's turn could not come. Refused too is a
 * write from work around a nested transaction that is open, whose rollback could undo it. What
 * decides is the async context a query is awaited in, so work outside is answered meanwhile.
 */
export function createSqliteTransactionRunner({
  file,
}: {
  readonly file: string;
}): PuniStoreTransactions<'sqlite', PuniSqliteDatabase> {
  const reader = openReader(file);
  const shared = shareFile(realpathSync(file));
  const { context, path, writes } = shared;
  let isClosed = false;

  const transact = async <T>(work: (connection: Database) => Promise<T>): Promise<T> => {
    if (isClosed) throw new PuniStoreClosed({ details: { file } });
    return writes.hold(async () => {
      const connection = connect(path, { create: false });
      try {
        connection.run('begin immediate');
        const value = await work(connection);
        connection.run('commit');
        return value;
      } finally {
        // SQLite rolls back what a connection closes without having committed.
        connection.close();
      }
    });
  };

  const transactionOn = (connection: Database) => {
    // A failed statement can end the transaction by itself, as `insert or rollback` does, and a
    // savepoint sent after that would begin another.
    const assertOpen = () => {
      if (!connection.inTransaction) {
        throw new PuniTransactionEnded({ details: { dialect: 'sqlite' } });
      }
    };
    const database: PuniSqliteDatabase = Object.assign(
      drizzle((...sent) => {
        transaction.assertMaySend(sent[0]);
        assertOpen();
        return Promise.resolve(perform(connection, sent));
      }),
      {
        transaction: async <T>(work: (nested: PuniSqliteDatabase) => Promise<T>) =>
          (PuniRunningTransaction.current(context) ?? transaction).nest(work),
      },
    );
    const transaction = new PuniRunningTransaction({
      dialect: 'sqlite',
      context,
      database,
      execute: (statement) => database.run(statement),
      send: (text) => {
        assertOpen();
        return Promise.resolve(connection.run(text));
      },
    });
    return transaction;
  };

  const run = async <T>(work: (transaction: PuniSqliteDatabase) => Promise<T>): Promise<T> =>
    PuniRunningTransaction.current(context)?.nest(work) ??
    transact((connection) => transactionOn(connection).perform(work));

  const database = Object.assign(
    drizzle(async (...sent) => {
      PuniRunningTransaction.assertOutside(context, sent[0]);
      if (isPlainSelect(sent[0])) return perform(reader, sent);
      return transact((connection) => Promise.resolve(perform(connection, sent)));
    }),
    { transaction: run },
  );

  return {
    dialect: 'sqlite',
    database,
    run,
    runningTransaction: () => PuniRunningTransaction.current(context),
    async close() {
      if (isClosed) return;
      isClosed = true;
      await writes.hold(() => {
        reader.close();
        return Promise.resolve();
      });
      shared.stores -= 1;
      if (shared.stores === 0) sharedFiles.delete(path);
    },
  };
}
