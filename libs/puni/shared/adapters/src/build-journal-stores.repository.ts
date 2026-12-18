import { Database } from 'bun:sqlite';
import { mkdirSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { PuniBuildJournalStores } from '@puni-monorepo/shared-ports';
import { PuniRunStoreUnopened } from './failures';

/** BEGIN IMMEDIATE orders claim changes across run stores. SQLite releases the lock
 * on process exit. The build file adapter atomically renames the entire claim. */
function withJournalClaim<Value>(directory: string, apply: (journal: string) => Value): Value {
  mkdirSync(directory, { recursive: true });
  const journal = realpathSync(directory);
  const database = new Database(join(journal, 'claim.lock.sqlite'), { create: true });
  try {
    database.run('PRAGMA busy_timeout = 5000');
    return database.transaction(() => apply(journal)).immediate();
  } finally {
    database.close();
  }
}

function storeFile(path: string): string {
  const { dev, ino } = statSync(path, { bigint: true });
  return String(dev) + '/' + String(ino);
}

function legacyBuildStores(records: string): string[] {
  const runs = join(records, 'dash', 'runs');
  return readdirSync(runs, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && /^\d{4}-\d{2}-\d{2}-build-/u.test(entry.name))
    .map((entry) => join(runs, entry.name, 'state.sqlite'));
}

export const buildJournals: PuniBuildJournalStores = {
  withJournalClaim,
  storeFile,
  canonicalPath: realpathSync,
  legacyBuildStores,
  snapshotAt(path) {
    const database = new Database(path, { readonly: true });
    try {
      return database.transaction(() => {
        const rows = database
          .query<{ run_id: string; record: string }, []>(
            'SELECT run_id, record FROM puni_runs LIMIT 2',
          )
          .all();
        const [row] = rows;
        if (rows.length !== 1 || !row)
          throw new PuniRunStoreUnopened({
            details: { store: path, reason: 'expected exactly one run' },
          });
        const latest = database
          .query<{ type: string; checkpoint: Uint8Array }, [string]>(
            "SELECT type, checkpoint FROM checkpoints WHERE thread_id = ? AND checkpoint_ns = '' ORDER BY checkpoint_id DESC LIMIT 1",
          )
          .get(row.run_id);
        return {
          runId: row.run_id,
          record: JSON.parse(row.record) as unknown,
          checkpoint:
            latest?.type === 'json'
              ? (JSON.parse(new TextDecoder().decode(latest.checkpoint)) as unknown)
              : undefined,
        };
      })();
    } finally {
      database.close();
    }
  },
};
