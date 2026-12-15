import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type } from 'arktype';
import { type SQL, sql } from 'drizzle-orm';
import { pgSchema, text as postgresText } from 'drizzle-orm/pg-core';
import { sqliteTable, text as sqliteText } from 'drizzle-orm/sqlite-core';
import { describeCause } from '@puni-monorepo/shared-failures';
import type { PuniStoreConfig } from './contract';
import {
  PuniAppliedMigrationDiffers,
  PuniMigrateCommandRefused,
  PuniMigrationsRefused,
  PuniRollBackOfNewerRefused,
} from './failures';
import { createPostgresTransactionRunner } from './postgres-transaction.repository';
import { createSqliteTransactionRunner } from './sqlite-transaction.repository';
import { readStoreConfig } from './store-config';

const dialects = ['sqlite', 'postgres'] as const;
type Dialect = (typeof dialects)[number];

interface Migration {
  readonly name: string;
  readonly hash: string;
  readonly up: readonly string[];
  readonly down: readonly string[];
}

/** What the database says of a migration applied to it. */
type MigrationRecord = Pick<Migration, 'name' | 'hash'>;

interface MigrationTransaction {
  readonly records: SQL;
  readonly send: (statement: SQL) => Promise<unknown>;
  readonly readRecords: () => Promise<readonly MigrationRecord[]>;
}

const committedMigrations = fileURLToPath(new URL('../migrations/', import.meta.url));
const drizzleSchema = pgSchema('drizzle');
/** Outside the schema `puni_auth`, which the first migration makes and its down.sql drops. */
const recordTables = {
  sqlite: sqliteTable('puni_auth_migration', {
    name: sqliteText('name').primaryKey(),
    hash: sqliteText('hash').notNull(),
  }),
  postgres: drizzleSchema.table('puni_auth_migration', {
    name: postgresText('name').primaryKey(),
    hash: postgresText('hash').notNull(),
  }),
};

const journalText = type('string.json.parse').to({ entries: type({ tag: 'string' }).array() });

function readJournal(directory: string, dialect: Dialect): readonly string[] {
  const path = join(directory, dialect, 'meta/_journal.json');
  const journal = journalText(readFileSync(path, 'utf8'));
  if (!(journal instanceof type.errors)) return journal.entries.map(({ tag }) => tag);
  throw new PuniMigrationsRefused({ details: { problems: [`${path}: ${journal.summary}`] } });
}

/** Judges the migrations of both dialects, so that neither can gain one the other lacks. */
function listMissingFiles(directory: string): readonly string[] {
  const listed = dialects.map((dialect) => ({
    dialect,
    journal: readJournal(directory, dialect),
    files: readdirSync(join(directory, dialect)).filter((file) => file.endsWith('.sql')),
  }));
  const names = new Set(
    listed.flatMap(({ journal, files }) => [
      ...journal,
      ...files.map((file) => file.replace(/(?:\.down)?\.sql$/u, '')),
    ]),
  );
  return [...names]
    .sort()
    .flatMap((name) =>
      listed.flatMap(({ dialect, journal, files }) => [
        ...[`${name}.sql`, `${name}.down.sql`]
          .filter((file) => !files.includes(file))
          .map((file) => `${name} has no ${file} for ${dialect}`),
        ...(journal.includes(name) ? [] : [`${name} is not in meta/_journal.json for ${dialect}`]),
      ]),
    );
}

function splitStatements(text: string): readonly string[] {
  return text
    .split('--> statement-breakpoint')
    .map((statement) => statement.trim())
    .filter((statement) => statement !== '');
}

function readMigrations(directory: string, dialect: Dialect): readonly Migration[] {
  const missing = listMissingFiles(directory);
  if (missing.length > 0) throw new PuniMigrationsRefused({ details: { problems: missing } });
  const migrations = readJournal(directory, dialect).map((name) => {
    const up = readFileSync(join(directory, dialect, `${name}.sql`), 'utf8');
    const down = readFileSync(join(directory, dialect, `${name}.down.sql`), 'utf8');
    return {
      name,
      hash: createHash('sha256').update(up).digest('hex'),
      up: splitStatements(up),
      down: splitStatements(down),
    };
  });
  // drizzle-kit writes it to rebuild a table, and SQLite ignores it inside a transaction.
  const problems = migrations
    .filter(({ up, down }) => [...up, ...down].some((text) => /pragma\s+foreign_keys/iu.test(text)))
    .map(
      ({ name }) =>
        `${name} sets the pragma foreign_keys for ${dialect}, which does nothing in the transaction it runs in, so a table it drops would take the rows that reference it along`,
    );
  if (problems.length > 0) throw new PuniMigrationsRefused({ details: { problems } });
  return migrations;
}

/** One transaction on a store of its own, which no other migrate step overlaps. */
async function transactAlone<T>(
  storeConfig: PuniStoreConfig,
  work: (transaction: MigrationTransaction) => Promise<T>,
): Promise<T> {
  if (storeConfig.dialect === 'sqlite') {
    const transactions = createSqliteTransactionRunner(storeConfig);
    const table = recordTables.sqlite;
    try {
      return await transactions.run((database) =>
        work({
          records: sql`${table}`,
          send: (statement) => database.run(statement),
          readRecords: () => database.select().from(table).orderBy(table.name),
        }),
      );
    } finally {
      await transactions.close();
    }
  }
  const transactions = createPostgresTransactionRunner(storeConfig);
  const table = recordTables.postgres;
  try {
    return await transactions.run(async (database) => {
      // Before the schema and table of the records exist there is no row or table to lock.
      await database.execute(
        sql`do 'begin perform pg_advisory_xact_lock(hashtext(''puni_auth_migration'')); end'`,
      );
      await database.execute(sql`create schema if not exists ${drizzleSchema}`);
      return work({
        records: sql`${table}`,
        send: (statement) => database.execute(statement),
        readRecords: () => database.select().from(table).orderBy(table.name),
      });
    });
  } finally {
    await transactions.close();
  }
}

/** What the database has of the migrations here, and the names of newer ones it has after them. */
interface AppliedMigrations {
  readonly applied: readonly Migration[];
  readonly newer: readonly string[];
}

/**
 * The migrations the database has, which must be the first of `migrations`, unchanged. Records
 * after all of them are newer migrations, of a later version that applied them before a rollback.
 */
async function readApplied(
  { records, send, readRecords }: MigrationTransaction,
  migrations: readonly Migration[],
): Promise<AppliedMigrations> {
  await send(
    sql`create table if not exists ${records} (name text primary key not null, hash text not null)`,
  );
  const recorded = await readRecords();
  for (const [index, { name, hash }] of recorded.slice(0, migrations.length).entries()) {
    const migration = migrations[index];
    if (migration?.name !== name || migration.hash !== hash) {
      throw new PuniAppliedMigrationDiffers({ details: { name } });
    }
  }
  return {
    applied: migrations.slice(0, recorded.length),
    newer: recorded.slice(migrations.length).map(({ name }) => name),
  };
}

interface MigrateOptions {
  readonly storeConfig: PuniStoreConfig;
  readonly directory?: string;
}

/** What a migrate step applied, and the newer migrations it found and left alone. */
interface MigrationOutcome {
  readonly applied: readonly string[];
  readonly newer: readonly string[];
}

async function applyPendingMigrations({
  storeConfig,
  directory = committedMigrations,
}: MigrateOptions): Promise<MigrationOutcome> {
  const migrations = readMigrations(directory, storeConfig.dialect);
  return transactAlone(storeConfig, async (transaction) => {
    const { applied, newer } = await readApplied(transaction, migrations);
    const pending = migrations.slice(applied.length);
    for (const { name, hash, up } of pending) {
      for (const statement of up) await transaction.send(sql.raw(statement));
      await transaction.send(
        sql`insert into ${transaction.records} (name, hash) values (${name}, ${hash})`,
      );
    }
    return { applied: pending.map(({ name }) => name), newer };
  });
}

/**
 * Applies the migrations the database lacks, all or none, and returns their names. It is a step
 * of its own, `bun libs/puni/user-platform/store/src/migrate.repository.ts`, run before the
 * service, since opening a store applies nothing; the store is the one `PUNI_STORE_DIALECT`,
 * `PUNI_STORE_FILE` and `PUNI_STORE_URL` name. With the argument `roll-back` the step undoes the
 * last migration.
 *
 * A database ahead of this version, with all the migrations here first and unchanged and newer
 * ones after them, gets nothing applied and the step says which it left, so the version before
 * starts on it after a rollback; roll-back there is refused, as its last migration is not one
 * here. A migration here that the database has changed, lacks or has out of order is refused.
 *
 * To add a migration, run in the store's directory, for `sqlite` and, as `postgresql`, `postgres`:
 * `bunx drizzle-kit generate --dialect=sqlite --schema=src/tables/sqlite.ts
 * --out=migrations/sqlite --name=<name>`, with one name for both. Then write its `.down.sql`
 * beside it by hand, its statements parted by `--> statement-breakpoint`.
 */
export async function migrateUserPlatformStore(
  options: MigrateOptions,
): Promise<readonly string[]> {
  return (await applyPendingMigrations(options)).applied;
}

/** Undoes the last migration applied by its down.sql; returns its name, or none if none was. */
export async function rollBackUserPlatformStore({
  storeConfig,
  directory = committedMigrations,
}: MigrateOptions): Promise<readonly string[]> {
  const migrations = readMigrations(directory, storeConfig.dialect);
  return transactAlone(storeConfig, async (transaction) => {
    const { applied, newer } = await readApplied(transaction, migrations);
    const newest = newer.at(-1);
    if (newest !== undefined) throw new PuniRollBackOfNewerRefused({ details: { name: newest } });
    const last = applied.at(-1);
    if (last === undefined) return [];
    for (const statement of last.down) await transaction.send(sql.raw(statement));
    await transaction.send(sql`delete from ${transaction.records} where name = ${last.name}`);
    return [last.name];
  });
}

function readStepStore(variables: Readonly<Record<string, string | undefined>>): PuniStoreConfig {
  const given = {
    dialect: variables['PUNI_STORE_DIALECT'],
    file: variables['PUNI_STORE_FILE'],
    url: variables['PUNI_STORE_URL'],
  };
  try {
    return readStoreConfig(Object.fromEntries(Object.entries(given).filter(([, value]) => value)));
  } catch (cause) {
    throw new PuniMigrateCommandRefused({ details: { reason: describeCause(cause) }, cause });
  }
}

if (import.meta.main) {
  const [argument, ...others] = process.argv.slice(2);
  if ((argument !== undefined && argument !== 'roll-back') || others.length > 0) {
    const reason = `it does not know ${[argument, ...others].join(' ')}`;
    throw new PuniMigrateCommandRefused({ details: { reason } });
  }
  const storeConfig = readStepStore(process.env);
  const namesText = (names: readonly string[]) =>
    names.length === 0 ? 'nothing' : names.join(', ');
  if (argument === undefined) {
    const { applied, newer } = await applyPendingMigrations({ storeConfig });
    const aheadNote =
      newer.length === 0 ? '' : `; the database is ahead of this version with ${namesText(newer)}`;
    process.stdout.write(`applied: ${namesText(applied)}${aheadNote}\n`);
  } else {
    process.stdout.write(
      `rolled back: ${namesText(await rollBackUserPlatformStore({ storeConfig }))}\n`,
    );
  }
}
