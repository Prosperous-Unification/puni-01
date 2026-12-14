import { onTestFinished } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { drizzleAdapter } from '@better-auth/drizzle-adapter';
import {
  generateDrizzleJson,
  generateMigration,
  generateSQLiteDrizzleJson,
  generateSQLiteMigration,
} from 'drizzle-kit/api';
import { type SQL, sql } from 'drizzle-orm';
import { text as pgText } from 'drizzle-orm/pg-core';
import { sqliteTable, text as sqliteText } from 'drizzle-orm/sqlite-core';
import type { PuniLockPort } from '@puni-monorepo/user-platform-ports';
import { authSchemaOptions } from './auth-schema';
import { createLockRows } from './lock-rows.repository';
import {
  createPostgresTransactionRunner,
  type PuniPostgresDatabase,
} from './postgres-transaction.repository';
import {
  createSqliteTransactionRunner,
  type PuniSqliteDatabase,
} from './sqlite-transaction.repository';
import * as postgresTables from './tables/postgres';
import * as sqliteTables from './tables/sqlite';

/** One table of notes, read and written through one database object of either dialect. */
interface TestNotes {
  add(id: string): Promise<void>;
  ids(): Promise<readonly string[]>;
  /** Sends `statement` as it is. */
  send(statement: SQL): Promise<void>;
  /** Runs `work` through the `transaction()` of the database object. */
  readonly transaction: <T>(work: (notes: TestNotes) => Promise<T>) => Promise<T>;
}

interface TestStore {
  /** The database object for use outside a transaction, for a library that takes one. */
  readonly database: PuniSqliteDatabase | PuniPostgresDatabase;
  /** Through `database`. */
  readonly notes: TestNotes;
  readonly locks: PuniLockPort;
  readonly run: <T>(work: (notes: TestNotes) => Promise<T>) => Promise<T>;
  /**
   * Has the pool open `count` connections, one for each of the reads it sends together; SQLite
   * needs none. A test of two requests at once calls it first: while the second waits for its
   * connection to open, the first may end, which hides a missing guard.
   */
  openConnections(count: number): Promise<void>;
}

const noteTables = {
  sqlite: sqliteTable('note', { id: sqliteText('id').primaryKey() }),
  postgres: postgresTables.puniAuth.table('note', { id: pgText('id').primaryKey() }),
};

function sqliteNotes(database: PuniSqliteDatabase): TestNotes {
  const table = noteTables.sqlite;
  return {
    async add(id) {
      await database.insert(table).values({ id });
    },
    async ids() {
      return (await database.select().from(table).orderBy(table.id)).map(({ id }) => id);
    },
    async send(statement) {
      await database.run(statement);
    },
    transaction: (work) => database.transaction((transaction) => work(sqliteNotes(transaction))),
  };
}

function postgresNotes(database: PuniPostgresDatabase): TestNotes {
  const table = noteTables.postgres;
  return {
    async add(id) {
      await database.insert(table).values({ id });
    },
    async ids() {
      return (await database.select().from(table).orderBy(table.id)).map(({ id }) => id);
    },
    async send(statement) {
      await database.execute(statement);
    },
    transaction: (work) => database.transaction((transaction) => work(postgresNotes(transaction))),
  };
}

/** The statements that make the generated tables and the table of notes in an empty database. */
const creations = {
  sqlite: async () =>
    generateSQLiteMigration(
      await generateSQLiteDrizzleJson({}),
      await generateSQLiteDrizzleJson({ ...sqliteTables, note: noteTables.sqlite }),
    ),
  postgres: () =>
    generateMigration(
      generateDrizzleJson({}),
      generateDrizzleJson({ ...postgresTables, note: noteTables.postgres }),
    ),
};

const cleanups: (() => Promise<void> | void)[] = [];

/** Runs `cleanup` when the running test ends, before those asked for earlier in it. */
function cleanUpAfterTest(cleanup: () => Promise<void> | void): void {
  if (cleanups.length === 0) {
    onTestFinished(async () => {
      for (const next of cleanups.splice(0).reverse()) await next();
    });
  }
  cleanups.push(cleanup);
}

/** A path with no file yet, in a directory removed when the test ends. */
export function createStorePath(): string {
  const directory = mkdtempSync(join(tmpdir(), 'puni-store-'));
  cleanUpAfterTest(() => {
    rmSync(directory, { recursive: true });
  });
  return join(directory, 'store.sqlite');
}

/** A runner closed when the test ends. */
export function openSqliteTransactions(file = createStorePath()) {
  const transactions = createSqliteTransactionRunner({ file });
  cleanUpAfterTest(() => transactions.close());
  return transactions;
}

async function openSqliteTestStore(): Promise<TestStore> {
  const transactions = openSqliteTransactions();
  const statements = await creations.sqlite();
  await transactions.run(async (transaction) => {
    for (const statement of statements) await transaction.run(sql.raw(statement));
  });
  return {
    database: transactions.database,
    notes: sqliteNotes(transactions.database),
    locks: createLockRows({ storeTransactions: transactions }),
    run: (work) => transactions.run((transaction) => work(sqliteNotes(transaction))),
    openConnections: () => Promise.resolve(),
  };
}

async function openPostgresTestStore(): Promise<TestStore> {
  const url = process.env['PUNI_TEST_POSTGRES_URL'];
  if (url === undefined) throw new Error('PUNI_TEST_POSTGRES_URL names no database to test on');
  const transactions = createPostgresTransactionRunner({ url });
  cleanUpAfterTest(() => transactions.close());
  const { database } = transactions;
  const statements = await creations.postgres();
  await transactions.run(async (transaction) => {
    await transaction.execute(sql`drop schema if exists ${postgresTables.puniAuth} cascade`);
    for (const statement of statements) await transaction.execute(sql.raw(statement));
  });
  return {
    database,
    notes: postgresNotes(database),
    locks: createLockRows({ storeTransactions: transactions }),
    run: (work) => transactions.run((transaction) => work(postgresNotes(transaction))),
    async openConnections(count) {
      const reads = Array.from({ length: count }, () =>
        database.execute<{ pid: number }>(sql`select pg_backend_pid() as pid`),
      );
      const answers = await Promise.all(reads);
      const opened = new Set(answers.flatMap(({ rows }) => rows.map(({ pid }) => pid))).size;
      if (opened !== count) {
        throw new Error(
          `${String(count)} reads sent together opened ${String(opened)} connections`,
        );
      }
    },
  };
}

/**
 * An empty store of `dialect` for the running test: a file of its own, or the schema `puni_auth`,
 * emptied, of the database `PUNI_TEST_POSTGRES_URL` names.
 */
export function openTestStore(dialect: 'sqlite' | 'postgres'): Promise<TestStore> {
  return dialect === 'sqlite' ? openSqliteTestStore() : openPostgresTestStore();
}

/** An empty store of `dialect`, its rows written and read by better-auth's adapter, as auth's are. */
export async function openTestRows(dialect: 'sqlite' | 'postgres') {
  const { database } = await openTestStore(dialect);
  const adapter = drizzleAdapter(
    database,
    dialect === 'sqlite'
      ? { provider: 'sqlite', schema: sqliteTables }
      : { provider: 'pg', schema: postgresTables },
  )(authSchemaOptions({ scimCredentialHashSecret: 'x'.repeat(32) }));
  return {
    add: (table: string, row: Readonly<Record<string, unknown>>) =>
      // eslint-disable-next-line id-denylist -- better-auth's adapter names the row so
      adapter.create({ model: table, data: { ...row }, forceAllowId: 'id' in row }),
    find: (table: string, field: string, value: string) =>
      adapter.findOne({ model: table, where: [{ field, value }] }),
    remove: (table: string, id: string) =>
      adapter.delete({ model: table, where: [{ field: 'id', value: id }] }),
  };
}
