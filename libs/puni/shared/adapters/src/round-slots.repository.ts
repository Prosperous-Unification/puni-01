import { Database } from 'bun:sqlite';
import { appendFileSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import type { PerformanceLog, ProcessStopper, RoundSlots } from '@puni-monorepo/shared-ports';

/**
 * The directory this host's puni state lives in: `PUNI_STATE_HOME`, else `puni` under
 * `XDG_STATE_HOME`, else `~/.local/state/puni`.
 */
export function hostStateDirectory(
  variables: Readonly<Record<string, string | undefined>>,
): string {
  const own = variables['PUNI_STATE_HOME'];
  if (own !== undefined && own !== '') return own;
  const xdg = variables['XDG_STATE_HOME'];
  return join(xdg !== undefined && xdg !== '' ? xdg : join(homedir(), '.local', 'state'), 'puni');
}

/**
 * The {@link RoundSlots} of this host, in `slots.sqlite` in its state directory, shared by every
 * puni process on it: taking a slot is one statement that counts the unexpired ones.
 */
export function createRoundSlots(): RoundSlots {
  let db: Database | undefined;
  const open = () => {
    if (db === undefined) {
      const path = join(hostStateDirectory(process.env), 'slots.sqlite');
      mkdirSync(dirname(path), { recursive: true });
      db = new Database(path, { create: true, strict: true });
      db.run('PRAGMA busy_timeout = 5000');
      db.run(
        'CREATE TABLE IF NOT EXISTS puni_slots (login TEXT NOT NULL, holder TEXT NOT NULL, until BIGINT NOT NULL, PRIMARY KEY (login, holder))',
      );
    }
    return db;
  };
  return {
    acquire(login, limit, holder, now, until) {
      const taken = open()
        .query(
          `INSERT OR REPLACE INTO puni_slots (login, holder, until)
            SELECT ?, ?, ? WHERE (SELECT COUNT(*) FROM puni_slots
              WHERE login = ? AND holder <> ? AND until > ?) < ?`,
        )
        .run(login, holder, until, login, holder, now, limit);
      return Promise.resolve(taken.changes === 1);
    },
    renew(login, holder, until) {
      const renewed = open()
        .query('UPDATE puni_slots SET until = ? WHERE login = ? AND holder = ?')
        .run(until, login, holder);
      return Promise.resolve(renewed.changes === 1);
    },
    release(login, holder) {
      open().query('DELETE FROM puni_slots WHERE login = ? AND holder = ?').run(login, holder);
      return Promise.resolve();
    },
  };
}

/** The {@link PerformanceLog} of this host: `rounds.jsonl` in its state directory, a line per round. */
export function createPerformanceLog(): PerformanceLog {
  return {
    append(entry) {
      const path = join(hostStateDirectory(process.env), 'rounds.jsonl');
      mkdirSync(dirname(path), { recursive: true });
      appendFileSync(path, `${JSON.stringify(entry)}\n`);
      return Promise.resolve();
    },
  };
}

/** The {@link ProcessStopper} of this host: `SIGTERM` to the process, one already gone no failure. */
export function createProcessStopper(): ProcessStopper {
  return {
    stop(pid) {
      try {
        process.kill(pid, 'SIGTERM');
      } catch (cause) {
        if (!(cause instanceof Error && 'code' in cause && cause.code === 'ESRCH')) {
          return Promise.reject(cause instanceof Error ? cause : new Error(String(cause)));
        }
      }
      return Promise.resolve();
    },
  };
}
