import { describe, expect, test } from 'bun:test';
import { rejects, throws } from 'node:assert/strict';
import { DiBag } from 'di-bag';
import { getTableConfig } from 'drizzle-orm/pg-core';

async function openStore(given: unknown) {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { readStoreConfig, storeModule } = await import('./index');
  const config = readStoreConfig(given);
  return DiBag.createBuilder()
    .withInstalledModules([storeModule])
    .withServices({
      storeConfig: DiBag.providerWithLifetime({
        provider: () => config,
        lifetime: 'singleton:one-per-container-tree',
      }),
    })
    .buildContainer();
}

describe('[p10] the store a configuration selects', () => {
  test('is the SQLite file it names where it names no dialect, closed with its container', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { createStorePath } = await import('./stores.test-host');
    const file = createStorePath();
    const container = await openStore({ file });
    const transactions = container.resolve('storeTransactions');
    expect(transactions.dialect).toBe('sqlite');
    expect(await Bun.file(file).exists()).toBe(true);
    await container.close();
    await rejects(
      transactions.run(() => Promise.resolve()),
      /closed/u,
    );
  });

  test('is the PostgreSQL database it names for that dialect, with nothing else changed', async () => {
    const container = await openStore({
      dialect: 'postgres',
      url: 'postgres://nobody@127.0.0.1:1/none',
    });
    expect(container.resolve('storeTransactions').dialect).toBe('postgres');
    await container.close();
  });

  test('keeps its rows in the schema puni_auth of PostgreSQL', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { lock_row } = await import('./tables/postgres');
    expect(getTableConfig(lock_row).schema).toBe('puni_auth');
  });

  test.each([
    ['no file', {}, 'file'],
    ['an empty file', { file: '' }, 'file'],
    ['postgres without a URL', { dialect: 'postgres', file: '/a' }, 'url'],
    ['another dialect', { dialect: 'mysql', url: 'mysql://hunter2@db' }, 'dialect'],
    [
      'a URL of another database',
      { dialect: 'postgres', url: 'mysql://hunter2@db' },
      'a postgres:// or postgresql:// URL',
    ],
  ])('%s is refused, naming what is wrong and no value', async (_name, given, named) => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { readStoreConfig } = await import('./index');
    throws(
      () => readStoreConfig(given),
      ({ message }: Error) => message.includes(named) && !message.includes('hunter2'),
    );
  });
});
