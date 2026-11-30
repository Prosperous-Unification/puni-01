import { afterEach, describe, expect, test } from 'bun:test';
import { rejects } from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RunStoreUnopened } from './failures';
import { createRunStores } from './run-stores.repository';

const directories: string[] = [];

/** `url` with a fixture user and password set, so no credential is written in this file. */
function withCredential(url: string): string {
  const parsed = new URL(url);
  parsed.username = 'fixture';
  parsed.password = 'not-a-secret';
  return parsed.toString();
}
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

describe('the run stores of this host', () => {
  test('a SQLite file keeps a checkpoint across openings', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'puni-run-stores-'));
    directories.push(directory);
    const location = { kind: 'sqlite', path: join(directory, 'runs.sqlite') } as const;
    const stores = createRunStores();
    const config = { configurable: { thread_id: 't', checkpoint_ns: '' } };
    const first = await stores.open(location);
    await first.checkpointer.put(
      config,
      {
        v: 4,
        id: '1',
        ts: '2031-01-01T00:00:00Z',
        channel_values: {},
        channel_versions: {},
        versions_seen: {},
      },
      { source: 'input', step: 0, parents: {} },
      {},
    );
    await first.close();

    const second = await stores.open(location);
    const tuple = await second.checkpointer.getTuple(config);
    await second.close();

    expect(tuple?.checkpoint.id).toBe('1');
  });

  test.each([
    [
      { kind: 'sqlite' as const, path: 'runs.sqlite' },
      'cannot open the run store runs.sqlite: the path is not absolute',
    ],
    [
      { kind: 'postgres' as const, url: withCredential('mysql://127.0.0.1/db') },
      'cannot open the run store mysql://127.0.0.1/db: the URL is not postgres:// or postgresql://',
    ],
  ])('%j is refused naming it', async (location, message) => {
    await rejects(createRunStores().open(location), (caught: unknown) => {
      expect(caught).toBeInstanceOf(RunStoreUnopened);
      expect((caught as Error).message).toBe(message);
      return true;
    });
  });

  test('an unreachable PostgreSQL store is refused without its password', async () => {
    await rejects(
      createRunStores().open({
        kind: 'postgres',
        url: withCredential('postgres://127.0.0.1:1/runs'),
      }),
      (caught: unknown) =>
        caught instanceof RunStoreUnopened &&
        caught.message.startsWith('cannot open the run store postgres://127.0.0.1:1/runs: ') &&
        !caught.message.includes('not-a-secret'),
    );
  });
});
