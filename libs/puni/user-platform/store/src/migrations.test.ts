import { describe, expect, test } from 'bun:test';
import { rejects } from 'node:assert/strict';
import { appendFileSync, cpSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sql } from 'drizzle-orm';
import type { PuniStoreConfig } from './contract';
import {
  createPostgresTransactionRunner,
  type PuniPostgresDatabase,
} from './postgres-transaction.repository';
import type { PuniSqliteDatabase } from './sqlite-transaction.repository';
import { createStorePath, openSqliteTransactions, openTestStore } from './stores.test-host';

const url = process.env['PUNI_TEST_POSTGRES_URL'];
/** PostgreSQL too where a database the tests may empty is given, as in the gate's postgres part. */
const reachedDialects =
  url === undefined ? (['sqlite'] as const) : (['sqlite', 'postgres'] as const);

async function loadSteps() {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  return import('./migrate.repository');
}

/** What each dialect says of its tables, but for the tests' own `note` and the migrate step's. */
const catalogQueries = {
  sqlite: [
    `select t.name, c.name, c.type, c."notnull", c.dflt_value, c.pk
      from sqlite_master t join pragma_table_xinfo(t.name) c
      where t.type = 'table' and t.name not in ('note', 'puni_auth_migration') order by 1, 2`,
    `select t.name, k."from", k."table", k."to", k.on_update, k.on_delete
      from sqlite_master t join pragma_foreign_key_list(t.name) k
      where t.type = 'table' order by 1, 2, 3`,
    `select tbl_name, name, sql from sqlite_master
      where type <> 'table' and tbl_name not in ('note', 'puni_auth_migration') order by 1, 2`,
  ],
  postgres: [
    `select table_name, column_name, data_type, udt_name, is_nullable, column_default
      from information_schema.columns
      where table_schema = 'puni_auth' and table_name <> 'note' order by 1, 2`,
    `select conrelid::regclass::text as of_table, conname, pg_get_constraintdef(oid) as definition
      from pg_constraint
      where connamespace = to_regnamespace('puni_auth')
        and conrelid <> coalesce(to_regclass('puni_auth.note'), 0) order by 1, 2`,
    `select tablename, indexname, indexdef from pg_indexes
      where schemaname = 'puni_auth' and tablename <> 'note' order by 1, 2`,
  ],
};

/** The columns, then the keys, then the indexes of a database. */
async function readCatalog(database: PuniSqliteDatabase | PuniPostgresDatabase) {
  const catalog: unknown[][] = [];
  if ('execute' in database) {
    for (const query of catalogQueries.postgres) {
      catalog.push((await database.execute(sql.raw(query))).rows);
    }
  } else {
    for (const query of catalogQueries.sqlite) catalog.push(await database.all(sql.raw(query)));
  }
  return catalog;
}

/** A store with nothing in it, not even a schema, and the reader of its catalog. */
async function makeEmptyStore(dialect: 'sqlite' | 'postgres') {
  if (dialect === 'sqlite') {
    const file = createStorePath();
    const storeConfig: PuniStoreConfig = { dialect, file };
    const { database } = openSqliteTransactions(file);
    return { storeConfig, readTables: () => readCatalog(database) };
  }
  const storeConfig: PuniStoreConfig = { dialect, url: url ?? '' };
  const usePostgres = async <T>(work: (database: PuniPostgresDatabase) => Promise<T>) => {
    const transactions = createPostgresTransactionRunner(storeConfig);
    try {
      return await work(transactions.database);
    } finally {
      await transactions.close();
    }
  };
  await usePostgres(async (database) => {
    await database.execute(sql`drop schema if exists puni_auth cascade`);
    await database.execute(sql`drop table if exists drizzle.puni_auth_migration`);
  });
  return { storeConfig, readTables: () => usePostgres(readCatalog) };
}

/** The committed migrations, copied to where a test may change them. */
function copyMigrations(): string {
  const directory = join(dirname(createStorePath()), 'migrations');
  cpSync(fileURLToPath(new URL('../migrations', import.meta.url)), directory, { recursive: true });
  return directory;
}

describe.each(reachedDialects)('[p10] the committed migrations on %s', (dialect) => {
  test('make the generated tables, and again after a roll back; migrateUserPlatformStore says how to add one', async () => {
    const { migrateUserPlatformStore, rollBackUserPlatformStore } = await loadSteps();
    const generated = await readCatalog((await openTestStore(dialect)).database);
    for (const part of generated) expect(part).not.toBeEmpty();
    const { storeConfig, readTables } = await makeEmptyStore(dialect);

    const applied = await migrateUserPlatformStore({ storeConfig });
    expect(applied).not.toBeEmpty();
    expect(await readTables()).toEqual(generated);

    for (const name of applied.toReversed()) {
      expect(await rollBackUserPlatformStore({ storeConfig })).toEqual([name]);
    }
    expect(await readTables()).toEqual([[], [], []]);

    expect(await migrateUserPlatformStore({ storeConfig })).toEqual(applied);
    expect(await readTables()).toEqual(generated);
  });
});

describe('[p10] the migrations the gate refuses', () => {
  async function refusal(directory: string): Promise<string> {
    const { migrateUserPlatformStore } = await loadSteps();
    const file = createStorePath();
    const storeConfig: PuniStoreConfig = { dialect: 'sqlite', file };
    let message = '';
    await rejects(migrateUserPlatformStore({ storeConfig, directory }), (failure: Error) => {
      ({ message } = failure);
      return true;
    });
    expect(await Bun.file(file).exists()).toBe(false);
    return message;
  }

  test('a migration without a down.sql for each dialect is refused by name', async () => {
    for (const dialect of ['sqlite', 'postgres']) {
      const directory = copyMigrations();
      rmSync(join(directory, dialect, '0000_auth_tables.down.sql'));
      expect(await refusal(directory)).toBe(
        `the store's migrations are refused: 0000_auth_tables has no 0000_auth_tables.down.sql for ${dialect}`,
      );
    }
  });

  test('a migration only one dialect has is refused for the other', async () => {
    const directory = copyMigrations();
    for (const file of ['0001_more.sql', '0001_more.down.sql']) {
      await Bun.write(join(directory, 'sqlite', file), 'select 1;');
    }
    const message = await refusal(directory);
    expect(message).toContain('0001_more has no 0001_more.sql for postgres');
    expect(message).toContain('0001_more has no 0001_more.down.sql for postgres');
    expect(message).toContain('0001_more is not in meta/_journal.json for sqlite');
  });

  test('a migration that counts on a pragma its transaction ignores is refused', async () => {
    const directory = copyMigrations();
    appendFileSync(
      join(directory, 'sqlite/0000_auth_tables.sql'),
      '--> statement-breakpoint\nPRAGMA foreign_keys=OFF;',
    );
    expect(await refusal(directory)).toContain('0000_auth_tables sets the pragma foreign_keys');
  });
});
