import { Database } from 'bun:sqlite';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import type {
  PuniPerformedRoundLog,
  PuniProcessStopper,
  PuniRoundSlots,
} from '@puni-monorepo/shared-ports';
import { stopGraceMs } from './agent-processes.repository';
import { runAwaited } from './bun-process-runner.repository';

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
 * The {@link PuniRoundSlots} of this host, in `slots.sqlite` in its state directory, shared by every
 * puni process on it: taking a slot is one statement that counts the unexpired ones.
 */
export function createRoundSlots(): PuniRoundSlots {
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

/** The {@link PuniPerformedRoundLog} of this host: `rounds.jsonl` in its state directory, a line per round. */
export function createPerformanceLog(): PuniPerformedRoundLog {
  return {
    append(entry) {
      const path = join(hostStateDirectory(process.env), 'rounds.jsonl');
      mkdirSync(dirname(path), { recursive: true });
      appendFileSync(path, `${JSON.stringify(entry)}\n`);
      return Promise.resolve();
    },
  };
}

/**
 * When process `pid` started, as the system says: on Linux the start time in `/proc`, elsewhere
 * what `ps` prints; `undefined` when no process has the id.
 */
async function startOf(pid: number): Promise<string | undefined> {
  if (existsSync('/proc/self/stat')) {
    let stat: string;
    try {
      stat = readFileSync(`/proc/${String(pid)}/stat`, 'utf8');
    } catch {
      return undefined;
    }
    // The fields after the command's name, which can hold spaces, closed by its last ')'.
    const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    // Field 3 is the state, field 22 the start time; a zombie has ended already.
    return fields[0] === 'Z' ? undefined : fields[19];
  }
  const run = await runAwaited(['ps', '-o', 'lstart=', '-p', String(pid)], {
    env: { PATH: process.env['PATH'] ?? '/usr/bin:/bin', LC_ALL: 'C' },
    timeoutMs: 10_000,
  });
  if (run === 'unstarted') throw new Error('ps could not be started to tell when a process began');
  const start = run.stdout.trim();
  return run.code === 0 && start !== '' ? start : undefined;
}

/** How often a stopper looks whether the process it signalled has ended, in milliseconds. */
const endPollMs = 50;

/** Whether process `pid` with `identity` has ended within `ms` milliseconds. */
async function endsWithin(pid: number, identity: string, ms: number): Promise<boolean> {
  for (let waited = 0; waited < ms; waited += endPollMs) {
    if ((await startOf(pid)) !== identity) return true;
    await Bun.sleep(endPollMs);
  }
  return (await startOf(pid)) !== identity;
}

/** Sends `signal` to the process group of `pid`; a group already gone is no failure. */
function signalGroup(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pid, signal);
  } catch (cause) {
    if (!(cause instanceof Error && 'code' in cause && cause.code === 'ESRCH')) throw cause;
  }
}

/**
 * The {@link PuniProcessStopper} of this host. A process is identified by when it started; it is
 * stopped as an agent is (see {@link stopGraceMs}): `SIGTERM` to its group, `SIGKILL` when it has
 * not ended within the grace, and then waited for as long again.
 */
export function createProcessStopper(): PuniProcessStopper {
  return {
    identify: startOf,
    async stop(pid, identity) {
      if ((await startOf(pid)) !== identity) return;
      signalGroup(pid, 'SIGTERM');
      if (await endsWithin(pid, identity, stopGraceMs)) return;
      signalGroup(pid, 'SIGKILL');
      if (await endsWithin(pid, identity, stopGraceMs)) return;
      throw new Error(`process ${String(pid)} is still running after it was killed`);
    },
  };
}
