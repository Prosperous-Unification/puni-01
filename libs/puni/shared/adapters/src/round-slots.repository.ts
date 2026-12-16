import { constants, Database } from 'bun:sqlite';
import { errnoOf, scrubbedFields } from '@puni-monorepo/shared-failures';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  statSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import type {
  PuniHeavyAdmission,
  PuniHeavyRequest,
  PuniPerformedRoundLog,
  PuniProcessStopper,
  PuniRoundSlots,
} from '@puni-monorepo/shared-ports';
import { stopGraceMs, workloadProcess } from './agent-processes.repository';
import { heavyAdmissionDirectory } from './host-configuration.repository';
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

/** Agent rounds share their login's limit within the configured state home. */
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
  return workloadProcess(pid, readText)?.start;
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

interface HeavyJob extends PuniHeavyRequest {
  readonly ticket: number;
  readonly status: 'waiting' | 'active' | 'ended';
  readonly pid: number;
  readonly start: string;
  readonly pgid: number;
  readonly boot: string;
  readonly reference: string | null;
  readonly child: number | null;
  readonly childStart: string | null;
  readonly childGroup: number | null;
}

function refuseAdmission(reason: string): never {
  throw new PuniToolFailed({ details: { tool: 'host admission', reason } });
}

/** The kernel still knows an orphan's group after its leader exits, even across accounts. */
function groupExists(group: number | null): boolean {
  if (group === null) return false;
  try {
    process.kill(-group, 0);
    return true;
  } catch (cause) {
    if (errnoOf(cause) === 'ESRCH') return false;
    if (errnoOf(cause) === 'EPERM') return true;
    throw cause;
  }
}

function hasEnded(job: HeavyJob, boot: string): boolean {
  if (job.boot !== boot) return true;
  if (workloadProcess(job.pid)?.start === job.start) return false;
  return job.status === 'waiting' || (!groupExists(job.pgid) && !groupExists(job.childGroup));
}

/** Move the served run behind every waiting run. Keep the last generation after completion. */
function endJob(db: Database, job: HeavyJob): void {
  db.query("UPDATE jobs SET status='ended', reference=NULL WHERE ticket=?").run(job.ticket);
  if (job.status === 'active') {
    db.query('UPDATE runs SET turn=(SELECT MAX(turn)+1 FROM runs) WHERE run=?').run(job.run);
  }
  db.query(
    "DELETE FROM runs WHERE run=? AND NOT EXISTS (SELECT 1 FROM jobs WHERE run=? AND status <> 'ended')",
  ).run(job.run, job.run);
}

function recordedJob(db: Database, request: PuniHeavyRequest) {
  return db
    .query<HeavyJob, [string, string]>('SELECT * FROM jobs WHERE run=? AND request=?')
    .get(request.run, request.request);
}

function isOwner(job: HeavyJob, request: PuniHeavyRequest, boot: string): boolean {
  return (
    job.generation === request.generation &&
    job.holder === request.holder &&
    job.boot === boot &&
    job.pid === process.pid &&
    workloadProcess(process.pid)?.start === job.start
  );
}

/** Each operation reopens the installed file without CREATE and checks its provisioned identity under the write lock. */
export function createHeavyAdmission(): PuniHeavyAdmission {
  return heavyAdmissionAt(heavyAdmissionDirectory);
}

export function heavyAdmissionAt(directory: string): PuniHeavyAdmission {
  const path = join(directory, 'heavy.sqlite');
  const boot = () => readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim();
  const transact = <T>(change: (db: Database, identity: string) => T): T => {
    const expected = readFileSync(join(directory, 'identity'), 'utf8').trim();
    const file = statSync(path, { bigint: true });
    const namespace = readlinkSync('/proc/self/ns/pid');
    if (!expected.startsWith(`${String(file.dev)}/${String(file.ino)}/${namespace}/`))
      refuseAdmission(`host admission database identity differs at ${path}`);
    const db = new Database(path, { readwrite: true, strict: true });
    try {
      db.run('PRAGMA busy_timeout = 5000');
      if (!db.query('SELECT 1 FROM authority WHERE identity=?').get(expected))
        refuseAdmission(`host admission database identity differs at ${path}`);
      db.run('PRAGMA journal_mode = PERSIST');
      return db
        .transaction(() => {
          const installed = statSync(path, { bigint: true });
          // Bun requires a pointer-sized buffer for SQLite's integer result.
          const moved = new Int32Array(2);
          if (
            db.fileControl(constants.SQLITE_FCNTL_HAS_MOVED, moved) !== 0 ||
            moved[0] !== 0 ||
            installed.dev !== file.dev ||
            installed.ino !== file.ino
          )
            refuseAdmission(`host admission database replaced at ${path}`);
          return change(db, expected);
        })
        .immediate();
    } finally {
      db.close();
    }
  };
  const changeActiveGrant = <T>(
    request: PuniHeavyRequest,
    change: (db: Database, job: HeavyJob) => T,
  ) =>
    transact((db) => {
      const job = recordedJob(db, request);
      if (!job || job.status !== 'active' || !isOwner(job, request, boot()))
        refuseAdmission('the process does not own this active grant generation');
      return change(db, job);
    });
  return {
    async acquire(request, { signal }) {
      const { run, holder, generation } = request;
      if (
        !run ||
        !holder ||
        !request.request ||
        !Number.isSafeInteger(generation) ||
        generation < 0
      )
        refuseAdmission('a heavy request needs a run, request, holder and nonnegative generation');
      const kernel = boot();
      signal.throwIfAborted();
      transact((db) => {
        const old = recordedJob(db, request);
        if (old) {
          if (generation <= old.generation || (old.status !== 'ended' && !hasEnded(old, kernel)))
            refuseAdmission('stale generation or outstanding heavy request');
          endJob(db, old);
          db.query('DELETE FROM jobs WHERE ticket=?').run(old.ticket);
        }
        const owner =
          workloadProcess(process.pid) ?? refuseAdmission('missing launcher process identity');
        db.query('INSERT OR IGNORE INTO runs SELECT ?,COALESCE(MAX(turn),0)+1 FROM runs').run(run);
        db.query(
          "INSERT INTO jobs(run,request,holder,generation,boot,pid,start,pgid,status) VALUES(?,?,?,?,?,?,?,?,'waiting')",
        ).run(
          run,
          request.request,
          holder,
          generation,
          kernel,
          owner.pid,
          owner.start,
          owner.group,
        );
      });
      try {
        for (;;) {
          signal.throwIfAborted();
          const admitted = transact((db, identity) => {
            const own = recordedJob(db, request);
            if (!own || own.status !== 'waiting' || !isOwner(own, request, kernel))
              refuseAdmission('lost waiting generation');
            const active = db.query<HeavyJob, []>("SELECT * FROM jobs WHERE status='active'").get();
            if (active) {
              if (!hasEnded(active, kernel)) return undefined;
              endJob(db, active);
            }
            const first = db.query<HeavyJob, []>(
              "SELECT jobs.* FROM jobs JOIN runs USING(run) WHERE status='waiting' ORDER BY turn,ticket LIMIT 1",
            );
            for (let next = first.get(); next?.ticket !== own.ticket; next = first.get()) {
              if (!next) refuseAdmission('missing run for waiting request');
              if (!hasEnded(next, kernel)) return undefined;
              endJob(db, next);
            }
            const reference = `${identity}/${crypto.randomUUID()}`;
            db.query("UPDATE jobs SET status='active', reference=?, renewed=? WHERE ticket=?").run(
              reference,
              Date.now(),
              own.ticket,
            );
            return reference;
          });
          if (admitted) return admitted;
          await Bun.sleep(50);
        }
      } catch (cause) {
        transact((db) => {
          const own = recordedJob(db, request);
          if (own?.status === 'waiting' && isOwner(own, request, kernel)) endJob(db, own);
        });
        throw cause;
      }
    },
    renew(request) {
      changeActiveGrant(request, (db, job) =>
        db.query('UPDATE jobs SET renewed=? WHERE ticket=?').run(Date.now(), job.ticket),
      );
    },
    delegate(request, childPid) {
      changeActiveGrant(request, (db, job) => {
        const child = workloadProcess(childPid);
        if (
          !child ||
          child.parent !== process.pid ||
          job.child !== null ||
          child.group !== child.pid
        )
          refuseAdmission('delegation requires one live direct child');
        db.query('UPDATE jobs SET child=?,childStart=?,childGroup=? WHERE ticket=?').run(
          child.pid,
          child.start,
          child.group,
          job.ticket,
        );
      });
    },
    delegatedRequest(reference) {
      return transact((db, identity) => {
        const job = db
          .query<HeavyJob, [string]>("SELECT * FROM jobs WHERE status='active' AND reference=?")
          .get(reference);
        const processIdentity = workloadProcess(process.pid);
        if (
          job &&
          reference.startsWith(identity + '/') &&
          processIdentity?.group === job.childGroup &&
          job.boot === boot() &&
          workloadProcess(job.pid)?.start === job.start
        ) {
          for (
            let member: ReturnType<typeof workloadProcess> = processIdentity;
            member;
            member = workloadProcess(member.parent)
          ) {
            if (member.pid === job.child && member.start === job.childStart) {
              const { run, request, holder, generation } = job;
              return { run, request, holder, generation };
            }
            if (!member.parent) break;
          }
        }
        return refuseAdmission('the active grant does not delegate to this process');
      });
    },
    release(request) {
      changeActiveGrant(request, (db, job) => {
        if (groupExists(job.childGroup)) refuseAdmission('the delegated workload is still running');
        endJob(db, job);
      });
    },
  };
}
