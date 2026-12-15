import { describe, expect, test } from 'bun:test';
import { rejects } from 'node:assert/strict';
import { appendFileSync, cpSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DiBag } from 'di-bag';
import { sql } from 'drizzle-orm';
import type { PuniStoreConfig } from './contract';
import { storeModule } from './module';
import { createPostgresTransactionRunner } from './postgres-transaction.repository';
import { createStorePath } from './stores.test-host';

const url = process.env['PUNI_TEST_POSTGRES_URL'];
/** PostgreSQL too where a database the tests may empty is given, as in the gate's postgres part. */
const reachedDialects =
  url === undefined ? (['sqlite'] as const) : (['sqlite', 'postgres'] as const);

async function loadSteps() {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  return import('./migrate.repository');
}

/** The configuration of a store with nothing in it, not even a schema. */
async function makeEmptyStore(dialect: 'sqlite' | 'postgres'): Promise<PuniStoreConfig> {
  if (dialect === 'sqlite') return { dialect, file: createStorePath() };
  const storeConfig = { dialect, url: url ?? '' };
  const transactions = createPostgresTransactionRunner(storeConfig);
  await transactions.database.execute(sql`drop schema if exists puni_auth cascade`);
  await transactions.database.execute(sql`drop table if exists drizzle.puni_auth_migration`);
  await transactions.close();
  return storeConfig;
}

/** The store's tables, read through the container a service opens. */
async function readTableNames(storeConfig: PuniStoreConfig): Promise<readonly unknown[]> {
  const container = DiBag.createBuilder()
    .withInstalledModules([storeModule])
    .withServices({
      storeConfig: DiBag.providerWithLifetime({
        provider: () => storeConfig,
        lifetime: 'singleton:one-per-container-tree',
      }),
    })
    .buildContainer();
  const { database } = container.resolve('storeTransactions');
  const names =
    'execute' in database
      ? (
          await database.execute(
            sql`select tablename from pg_tables where schemaname = 'puni_auth' order by 1`,
          )
        ).rows.map((row) => row['tablename'])
      : (
          await database.all<[string]>(
            sql`select name from sqlite_master where type = 'table' and name <> 'puni_auth_migration' order by 1`,
          )
        ).map(([name]) => name);
  await container.close();
  return names;
}

/** The committed migrations and a second one, `name`, whose last statement is `last`. */
async function writeMoreMigrations({
  last,
  name = '0001_more',
}: {
  readonly last: string;
  readonly name?: string;
}): Promise<string> {
  const directory = join(dirname(createStorePath()), 'migrations');
  cpSync(fileURLToPath(new URL('../migrations', import.meta.url)), directory, { recursive: true });
  for (const [dialect, table] of [
    ['sqlite', 'more'],
    ['postgres', 'puni_auth.more'],
  ] as const) {
    const path = (file: string) => join(directory, dialect, file);
    const up = `create table ${table} (id text);\n--> statement-breakpoint\n${last}`;
    await Bun.write(path(`${name}.sql`), up);
    await Bun.write(path(`${name}.down.sql`), `drop table ${table};`);
    const journal = { entries: [{ tag: '0000_auth_tables' }, { tag: name }] };
    await Bun.write(path('meta/_journal.json'), JSON.stringify(journal));
  }
  return directory;
}

/** Runs the migrate step as a deployment does, with only `variables` naming a store. */
async function runStep(variables: Readonly<Record<string, string>>, ...args: string[]) {
  const script = fileURLToPath(new URL('migrate.repository.ts', import.meta.url));
  const child = Bun.spawn([process.execPath, script, ...args], {
    env: { PATH: process.env['PATH'] ?? '', ...variables },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { stdout, stderr, exitCode };
}

/** The variables a deployment gives the migrate step to name `storeConfig`. */
function stepVariablesOf(storeConfig: PuniStoreConfig): Readonly<Record<string, string>> {
  return storeConfig.dialect === 'sqlite'
    ? { PUNI_STORE_FILE: storeConfig.file }
    : { PUNI_STORE_DIALECT: 'postgres', PUNI_STORE_URL: storeConfig.url };
}

const printed = (stdout: string) => ({ stdout, stderr: '', exitCode: 0 });

describe.each(reachedDialects)('[p10] the migrate step on %s', (dialect) => {
  test('makes the tables, which opening the store does not', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { migrateUserPlatformStore } = await import('./index');
    const storeConfig = await makeEmptyStore(dialect);
    expect(await readTableNames(storeConfig)).toEqual([]);
    await migrateUserPlatformStore({ storeConfig });
    expect(await readTableNames(storeConfig)).toContain('user');
  });

  test('runs as a Bun script on the store its environment names', async () => {
    const storeConfig = await makeEmptyStore(dialect);
    const variables = stepVariablesOf(storeConfig);
    expect(await runStep(variables)).toEqual(printed('applied: 0000_auth_tables\n'));
    expect(await runStep(variables)).toEqual(printed('applied: nothing\n'));
    expect(await runStep(variables, 'roll-back')).toEqual(
      printed('rolled back: 0000_auth_tables\n'),
    );
    expect(await readTableNames(storeConfig)).toEqual([]);
    expect(await runStep(variables, 'roll-back')).toEqual(printed('rolled back: nothing\n'));
  });

  test('applies each migration once where two steps run at once', async () => {
    const { migrateUserPlatformStore } = await loadSteps();
    const storeConfig = await makeEmptyStore(dialect);
    const applied = await Promise.all([
      migrateUserPlatformStore({ storeConfig }),
      migrateUserPlatformStore({ storeConfig }),
    ]);
    expect(applied.flat()).toEqual(['0000_auth_tables']);
  });

  test('applies all that is pending or, where one fails, nothing', async () => {
    const { migrateUserPlatformStore } = await loadSteps();
    const storeConfig = await makeEmptyStore(dialect);
    const failing = await writeMoreMigrations({ last: 'insert into nowhere values (1);' });
    await rejects(migrateUserPlatformStore({ storeConfig, directory: failing }), /nowhere/u);
    expect(await readTableNames(storeConfig)).toEqual([]);
    const whole = await writeMoreMigrations({ last: 'select 1;' });
    expect(await migrateUserPlatformStore({ storeConfig, directory: whole })).toEqual([
      '0000_auth_tables',
      '0001_more',
    ]);
    expect(await readTableNames(storeConfig)).toContain('more');
  });

  test('rolls back the last migration alone', async () => {
    const { migrateUserPlatformStore, rollBackUserPlatformStore } = await loadSteps();
    const storeConfig = await makeEmptyStore(dialect);
    const directory = await writeMoreMigrations({ last: 'select 1;' });
    await migrateUserPlatformStore({ storeConfig, directory });
    expect(await rollBackUserPlatformStore({ storeConfig, directory })).toEqual(['0001_more']);
    const names = await readTableNames(storeConfig);
    expect(names).toContain('user');
    expect(names).not.toContain('more');
  });

  test('refuses a database whose migrations are not the ones here', async () => {
    const { migrateUserPlatformStore, rollBackUserPlatformStore } = await loadSteps();
    const storeConfig = await makeEmptyStore(dialect);
    const directory = await writeMoreMigrations({ last: 'select 1;' });
    await migrateUserPlatformStore({ storeConfig, directory });
    const other = await writeMoreMigrations({ last: 'select 1;', name: '0001_less' });
    const missing = /has the migration 0001_more, which is not the next one here/u;
    await rejects(migrateUserPlatformStore({ storeConfig, directory: other }), missing);
    await rejects(rollBackUserPlatformStore({ storeConfig, directory: other }), missing);
    const reordered = await writeMoreMigrations({ last: 'select 1;' });
    const entries = [{ tag: '0001_more' }, { tag: '0000_auth_tables' }];
    await Bun.write(join(reordered, dialect, 'meta/_journal.json'), JSON.stringify({ entries }));
    const outOfOrder = /has the migration 0000_auth_tables, which is not the next one here/u;
    await rejects(migrateUserPlatformStore({ storeConfig, directory: reordered }), outOfOrder);
    appendFileSync(join(directory, dialect, '0000_auth_tables.sql'), '\n');
    const changed =
      /has the migration 0000_auth_tables, which is not the next one here or not the same/u;
    await rejects(migrateUserPlatformStore({ storeConfig, directory }), changed);
    await rejects(rollBackUserPlatformStore({ storeConfig, directory }), changed);
  });
});

test('[p20] a database that is ahead applies nothing', async () => {
  const { migrateUserPlatformStore, rollBackUserPlatformStore } = await loadSteps();
  for (const dialect of reachedDialects) {
    const storeConfig = await makeEmptyStore(dialect);
    const directory = await writeMoreMigrations({ last: 'select 1;' });
    await migrateUserPlatformStore({ storeConfig, directory });
    expect(await migrateUserPlatformStore({ storeConfig })).toEqual([]);
    const variables = stepVariablesOf(storeConfig);
    expect(await runStep(variables)).toEqual(
      printed('applied: nothing; the database is ahead of this version with 0001_more\n'),
    );
    const newer = /the database's last migration 0001_more is newer than this version/u;
    await rejects(rollBackUserPlatformStore({ storeConfig }), newer);
    const rolledBack = await runStep(variables, 'roll-back');
    expect(rolledBack.exitCode).toBe(1);
    expect(rolledBack.stderr).toMatch(newer);
    const names = await readTableNames(storeConfig);
    expect(names).toContain('more');
    expect(names).toContain('user');
  }
});

describe('[p10] the migrate script', () => {
  test('names the variable of a store it is not given and the argument it does not know', async () => {
    const unset = await runStep({ PUNI_STORE_DIALECT: 'postgres', PUNI_STORE_URL: 'x://hunter2' });
    expect(unset.exitCode).toBe(1);
    expect(unset.stderr).toContain('url must be a postgres:// or postgresql:// URL');
    expect(unset.stderr).toContain('PUNI_STORE_URL');
    expect(unset.stderr).not.toContain('hunter2');
    const unknown = await runStep({ PUNI_STORE_FILE: createStorePath() }, 'down');
    expect(unknown.exitCode).toBe(1);
    expect(unknown.stderr).toContain('it does not know down; it takes roll-back or no argument');
  });
});
