import { Database } from 'bun:sqlite';
import { errnoOf, isMissingPath, scrubbedFields } from '@puni-monorepo/shared-failures';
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
import { PuniToolFailed, PuniProcessUnstoppable } from './failures';

export function hostStateDirectory(
  variables: Readonly<Record<string, string | undefined>>,
): string {
  const own = variables['PUNI_STATE_HOME'];
  if (own !== undefined && own !== '') return own;
  const xdg = variables['XDG_STATE_HOME'];
  return join(xdg !== undefined && xdg !== '' ? xdg : join(homedir(), '.local', 'state'), 'puni');
}

/** Taking a slot is one statement: every puni process on the host shares the file. */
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
    acquire(login, { limit, holder, now, until }) {
      const taken = open()
        .query(
          `INSERT OR REPLACE INTO puni_slots (login, holder, until)
            SELECT ?, ?, ? WHERE (SELECT COUNT(*) FROM puni_slots
              WHERE login = ? AND holder <> ? AND until > ?) < ?`,
        )
        .run(login, holder, until, login, holder, now, limit);
      return Promise.resolve(taken.changes === 1);
    },
    renew(login, { holder, until }) {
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

export function createPerformanceLog(): PuniPerformedRoundLog {
  return {
    append(entry) {
      const path = join(hostStateDirectory(process.env), 'rounds.jsonl');
      mkdirSync(dirname(path), { recursive: true });
      appendFileSync(path, `${JSON.stringify(scrubbedFields(entry))}\n`);
      return Promise.resolve();
    },
  };
}

/** `undefined` once the process has ended: no stat file, or ESRCH when reaped mid-read. */
export function readProcStart(
  pid: number,
  readText: (path: string) => string = (path) => readFileSync(path, 'utf8'),
): string | undefined {
  let stat: string;
  try {
    stat = readText(`/proc/${String(pid)}/stat`);
  } catch (cause) {
    if (isMissingPath(cause) || errnoOf(cause) === 'ESRCH') return undefined;
    throw cause;
  }
  // The fields after the command's name, which can hold spaces, closed by its last ')'.
  const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
  // Field 3 is the state, field 22 the start time; a zombie has ended already.
  return fields[0] === 'Z' ? undefined : fields[19];
}

async function startOf(pid: number): Promise<string | undefined> {
  if (existsSync('/proc/self/stat')) return readProcStart(pid);
  const run = await runAwaited(['ps', '-o', 'lstart=', '-p', String(pid)], {
    env: { PATH: process.env['PATH'] ?? '/usr/bin:/bin', LC_ALL: 'C' },
    timeoutMs: 10_000,
  });
  if (run === 'unstarted')
    throw new PuniToolFailed({
      details: { tool: 'ps', reason: 'ps could not be started to tell when a process began' },
    });
  const start = run.stdout.trim();
  return run.code === 0 && start !== '' ? start : undefined;
}

const endPollMs = 50;

async function endsWithin(pid: number, identity: string, ms: number): Promise<boolean> {
  for (let waited = 0; waited < ms; waited += endPollMs) {
    if ((await startOf(pid)) !== identity) return true;
    await Bun.sleep(endPollMs);
  }
  return (await startOf(pid)) !== identity;
}

function signalGroup(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pid, signal);
  } catch (cause) {
    if (errnoOf(cause) !== 'ESRCH') throw cause;
  }
}

/** A process is identified by when it started as well as by its pid. */
export function createProcessStopper(): PuniProcessStopper {
  return {
    identify: startOf,
    async stop(pid, identity) {
      if ((await startOf(pid)) !== identity) return;
      signalGroup(pid, 'SIGTERM');
      if (await endsWithin(pid, identity, stopGraceMs)) return;
      signalGroup(pid, 'SIGKILL');
      if (await endsWithin(pid, identity, stopGraceMs)) return;
      throw new PuniProcessUnstoppable({ details: { pid } });
    },
  };
}
