import { type } from 'arktype';
import { describeCause } from '@puni-monorepo/shared-failures';
import type { PuniClock, PuniFileSystem, PuniIds, PuniTestServiceHost } from './contract';
import { dockerArgvOf, type PuniDockerAnswer, type PuniDockerRunner, runDocker } from './docker';
import {
  PuniLeaseCommandFailed,
  PuniLeaseCommentUnreadable,
  PuniLeaseNameRefused,
  PuniLeaseServerDown,
} from './failures';
import { isProcessOwnerGone } from './owner';
import { type PuniServicesNamespace, serviceContainerOf } from './services';
import type { PuniTargetState } from './state';
import type { PuniServiceTarget } from './target';

/**
 * A holder renews its lease every `renewEveryMs`, each renewal setting its expiry `expiryMs` ahead,
 * so two renewals may be missed before a live holder's lease counts as released.
 */
export const leaseTiming = { expiryMs: 15 * 60_000, renewEveryMs: 5 * 60_000 } as const;

/**
 * The PostgreSQL session-level advisory lock (the bytes of "puni") under which a lease is created
 * and leases are listed, so a listing never sees a creation in progress. Its session holds it, and
 * the server releases it when the session ends, however it ends.
 */
export const leaseLockKey = 0x70_75_6e_69;

/** A lease database: the prefix and the id, so no other name reaches SQL. */
export const leaseDatabasePattern = /^puni_lease_[\da-f]{32}$/u;

const superuser = 'postgres';
const maintenanceDatabase = 'postgres';

export interface PuniLeaseServer {
  readonly target: PuniServiceTarget;
  readonly container: string;
  /** Names the superuser with the generated password; its database is replaced by a lease's. */
  readonly url: URL;
}

export interface PuniLeaseHolding {
  /** The process that holds it, as `readProcessOwner` names one. */
  readonly owner: string;
  readonly expires: Date;
}

export interface PuniServiceLease extends PuniLeaseHolding {
  readonly database: string;
  readonly url: URL;
}

/** A lease database as a listing saw it under {@link leaseLockKey}; no comment is no holding. */
export interface PuniListedLease {
  readonly database: string;
  readonly comment: string | undefined;
}

/** `held`, `released` (to drop), or `interrupted`: a creation whose session ended before its comment. */
export type PuniLeaseVerdict = 'held' | 'released' | 'interrupted';

/** `name`, refused naming {@link leaseDatabasePattern} when it is not a lease database's. */
export function requireLeaseDatabase(name: string): string {
  if (!leaseDatabasePattern.test(name)) {
    throw new PuniLeaseNameRefused({ details: { name, pattern: leaseDatabasePattern.source } });
  }
  return name;
}

/** The Postgres server of `target`, or none when its state has no Postgres started. */
export function leaseServerOf(
  namespace: PuniServicesNamespace,
  target: PuniServiceTarget,
  state: PuniTargetState,
): PuniLeaseServer | undefined {
  const postgres = state.services.postgres;
  if (postgres === undefined) return undefined;
  const port = postgres.forward?.port ?? postgres.port;
  const url = new URL(`postgres://127.0.0.1:${String(port)}/${maintenanceDatabase}`);
  url.username = superuser;
  url.password = state.credentials.postgresPassword;
  return { target, container: serviceContainerOf(namespace, target.name, 'postgres'), url };
}

const sqlText = (text: string): string => `'${text.replaceAll("'", "''")}'`;
const takeLock = `DO $$BEGIN PERFORM pg_advisory_lock(${String(leaseLockKey)}); END$$`;
const releaseLock = `DO $$BEGIN PERFORM pg_advisory_unlock(${String(leaseLockKey)}); END$$`;
const dropStatement = (database: string): string =>
  `DROP DATABASE IF EXISTS ${requireLeaseDatabase(database)} WITH (FORCE)`;

/** One psql session in `container`, stopping at its first error, named `application` when given. */
function psqlArgs(
  container: string,
  statements: readonly string[],
  application?: string,
): string[] {
  return [
    'exec',
    ...(application === undefined ? [] : ['--env', `PGAPPNAME=${application}`]),
    container,
    'psql',
    `--username=${superuser}`,
    `--dbname=${maintenanceDatabase}`,
    '--no-psqlrc',
    '--quiet',
    '--tuples-only',
    '--no-align',
    '--set=ON_ERROR_STOP=1',
    ...statements.map((statement) => `--command=${statement}`),
  ];
}

async function runPsql(
  processRunner: PuniDockerRunner,
  server: PuniLeaseServer,
  step: string,
  statements: readonly string[],
): Promise<string> {
  const answer = await runDocker(
    processRunner,
    server.target,
    psqlArgs(server.container, statements),
  );
  if (answer.exitCode !== 0) {
    await refuseIfServerDown(processRunner, server, step);
    const reason =
      answer.stderr === '' ? `it exited with ${String(answer.exitCode)}` : answer.stderr;
    throw new PuniLeaseCommandFailed({ details: { step, container: server.container, reason } });
  }
  return answer.stdout;
}

/**
 * Refuses naming Postgres as down when the container of `server` is not running, as after down
 * removed it while `step` waited for {@link leaseLockKey}.
 */
async function refuseIfServerDown(
  processRunner: PuniDockerRunner,
  server: PuniLeaseServer,
  step: string,
): Promise<void> {
  const running = await runDocker(processRunner, server.target, [
    'inspect',
    '--format',
    '{{.State.Running}}',
    server.container,
  ]);
  if (running.exitCode === 0 && running.stdout === 'true') return;
  const details = { target: server.target.name, container: server.container, step };
  throw new PuniLeaseServerDown({ details });
}

const commentOf = ({ owner, expires }: PuniLeaseHolding): string =>
  JSON.stringify({ owner, expires: expires.toISOString() });

const expiryFrom = (clock: PuniClock): Date =>
  new Date(clock.now().getTime() + leaseTiming.expiryMs);

function leaseUrlOf(server: PuniLeaseServer, database: string): URL {
  const url = new URL(server.url);
  url.pathname = `/${database}`;
  return url;
}

/**
 * One session under {@link leaseLockKey} creates the database and then its comment, so a session
 * that dies between the two leaves a database with no comment.
 */
export async function takeLease(
  ports: {
    readonly processRunner: PuniDockerRunner;
    readonly clock: PuniClock;
    readonly ids: PuniIds;
  },
  server: PuniLeaseServer,
  owner: string,
): Promise<PuniServiceLease> {
  const database = requireLeaseDatabase(`puni_lease_${ports.ids.unique().replaceAll('-', '')}`);
  const holding = { owner, expires: expiryFrom(ports.clock) };
  await runPsql(ports.processRunner, server, `create the lease database ${database}`, [
    takeLock,
    `CREATE DATABASE ${database}`,
    `COMMENT ON DATABASE ${database} IS ${sqlText(commentOf(holding))}`,
    releaseLock,
  ]);
  return { database, ...holding, url: leaseUrlOf(server, database) };
}

/**
 * Moves the expiry of `lease` ahead by rewriting its comment under {@link leaseLockKey}, so it
 * waits out a down that counted the lease expired and then fails; a lease already dropped is an
 * error.
 */
export async function renewLease(
  ports: { readonly processRunner: PuniDockerRunner; readonly clock: PuniClock },
  server: PuniLeaseServer,
  lease: PuniServiceLease,
): Promise<PuniServiceLease> {
  const renewed = { ...lease, expires: expiryFrom(ports.clock) };
  const database = requireLeaseDatabase(lease.database);
  await runPsql(ports.processRunner, server, `renew the lease database ${database}`, [
    takeLock,
    `COMMENT ON DATABASE ${database} IS ${sqlText(commentOf(renewed))}`,
    releaseLock,
  ]);
  return renewed;
}

/** Drops the lease database `database`, a connection to it too; one already gone is the same. */
export async function dropLease(
  processRunner: PuniDockerRunner,
  server: PuniLeaseServer,
  database: string,
): Promise<void> {
  await runPsql(processRunner, server, `drop the lease database ${database}`, [
    dropStatement(database),
  ]);
}

export async function releaseLease(
  processRunner: PuniDockerRunner,
  server: PuniLeaseServer,
  lease: PuniServiceLease,
): Promise<void> {
  await dropLease(processRunner, server, lease.database);
}

/** Drops `lease` once this process has ended, however it ended, through the host's exit helper. */
export function releaseLeaseWithThisProcess(
  host: Pick<PuniTestServiceHost, 'releaseWithThisProcess'>,
  server: PuniLeaseServer,
  lease: PuniServiceLease,
): void {
  const args = psqlArgs(server.container, [dropStatement(lease.database)]);
  host.releaseWithThisProcess(dockerArgvOf(server.target, args));
}

const listed = type({ database: 'string', comment: 'string | null' }).array();

/** The lease databases of `server`, listed under {@link leaseLockKey}. */
export async function listLeases(
  processRunner: PuniDockerRunner,
  server: PuniLeaseServer,
): Promise<PuniListedLease[]> {
  return listLeasesLocked(processRunner, server, 'taken for the listing');
}

/**
 * The lease databases of `server`, listed while another session of this command holds
 * {@link leaseLockKey} (see holdLeaseLock), so no creation is in progress and none starts.
 */
export async function listLeasesWhileLockHeld(
  processRunner: PuniDockerRunner,
  server: PuniLeaseServer,
): Promise<PuniListedLease[]> {
  return listLeasesLocked(processRunner, server, 'held by another session');
}

async function listLeasesLocked(
  processRunner: PuniDockerRunner,
  server: PuniLeaseServer,
  lock: 'taken for the listing' | 'held by another session',
): Promise<PuniListedLease[]> {
  const each = `json_build_object('database', datname, 'comment', shobj_description(oid, 'pg_database'))`;
  const select = `SELECT coalesce(json_agg(${each} ORDER BY datname), '[]') FROM pg_database WHERE datname ~ ${sqlText(leaseDatabasePattern.source)}`;
  const statements = lock === 'taken for the listing' ? [takeLock, select, releaseLock] : [select];
  const printed = await runPsql(processRunner, server, 'list the lease databases', statements);
  let parsed: unknown;
  try {
    parsed = JSON.parse(printed);
  } catch (cause) {
    const reason = `it printed no JSON (${describeCause(cause)}): ${printed}`;
    const details = { step: 'list the lease databases', container: server.container, reason };
    throw new PuniLeaseCommandFailed({ details, cause });
  }
  const leases = listed(parsed);
  if (leases instanceof type.errors) {
    const reason = `it printed no listing: ${leases.summary}`;
    const details = { step: 'list the lease databases', container: server.container, reason };
    throw new PuniLeaseCommandFailed({ details });
  }
  return leases.map(({ database, comment }) => ({
    database: requireLeaseDatabase(database),
    comment: comment ?? undefined,
  }));
}

const recordedHolding = type({
  '+': 'reject',
  owner: 'string > 0',
  expires: 'string.date.iso.parse',
});

/** What the comment of `lease` records, or none when it has no comment. */
export function leaseHoldingOf({
  database,
  comment,
}: PuniListedLease): PuniLeaseHolding | undefined {
  if (comment === undefined) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(comment);
  } catch (cause) {
    const problems = [`it is not JSON: ${describeCause(cause)}`];
    throw new PuniLeaseCommentUnreadable({ details: { database, problems }, cause });
  }
  const holding = recordedHolding(parsed);
  if (holding instanceof type.errors) {
    const problems = [...holding].map(({ propString, message }) =>
      propString === '' ? message : `${propString} ${message}`,
    );
    throw new PuniLeaseCommentUnreadable({ details: { database, problems } });
  }
  return holding;
}

/**
 * Released once its owner is gone as seen from here or its expiry passed; an owner this machine
 * cannot see, such as another machine's on a remote target, holds it until its expiry passes.
 */
export function leaseVerdictOf(
  lease: PuniListedLease,
  now: Date,
  files: Pick<PuniFileSystem, 'readText' | 'readLink'>,
): PuniLeaseVerdict {
  const holding = leaseHoldingOf(lease);
  if (holding === undefined) return 'interrupted';
  const isReleased =
    holding.expires.getTime() <= now.getTime() || isProcessOwnerGone(holding.owner, files);
  return isReleased ? 'released' : 'held';
}

/** A new holder of {@link leaseLockKey} for holdLeaseLock, the application name of its session. */
export const newLeaseLockHolder = (ids: PuniIds): string =>
  `puni-lease-hold-${ids.unique().replaceAll('-', '')}`;

/** How a hold's session names the process that keeps it, so it can be found once that is gone. */
const holdOwnerPattern = /\/\* puni-lease-hold-owner: ([\w :[\]-]+) \*\//u;

/**
 * One psql session that takes {@link leaseLockKey} for `holder` and keeps it, with no time limit,
 * until it is ended: by its container's removal, by endLeaseLockHold, or by the exit helper
 * endLeaseLockHoldWithThisProcess registers. A lease take meanwhile waits. `owner` (as
 * readProcessOwner names one) is written into the session's query, so endGoneLeaseLockHolds can
 * end a hold whose process was killed before any of those ran. The answer is how it ended.
 */
export function holdLeaseLock(
  processRunner: PuniDockerRunner,
  server: PuniLeaseServer,
  holder: string,
  owner: string,
): Promise<PuniDockerAnswer> {
  const marked = `/* puni-lease-hold-owner: ${owner} */`;
  if (holdOwnerPattern.exec(marked)?.[1] !== owner) {
    throw new PuniLeaseCommandFailed({
      details: {
        step: 'hold the lease lock',
        container: server.container,
        reason: `the process owner ${owner} cannot be written into the hold's query`,
      },
    });
  }
  // One statement, so the marker is in the session's query while it waits for the lock too.
  const statements = [
    `DO $$BEGIN ${marked} PERFORM pg_advisory_lock(${String(leaseLockKey)}); LOOP PERFORM pg_sleep(3600); END LOOP; END$$`,
  ];
  return runDocker(processRunner, server.target, psqlArgs(server.container, statements, holder));
}

const listedHolds = type({ holder: 'string', query: 'string' }).array();

/**
 * Ends every hold of {@link leaseLockKey} whose owner `isGone` answers true for, as when the process
 * that kept it was killed: its lock is released. Answers the holders it ended.
 */
export async function endGoneLeaseLockHolds(
  processRunner: PuniDockerRunner,
  server: PuniLeaseServer,
  isGone: (owner: string) => boolean,
): Promise<readonly string[]> {
  const printed = await runPsql(processRunner, server, 'list the lease lock holds', [
    `SELECT coalesce(json_agg(json_build_object('holder', application_name, 'query', query)), '[]') FROM pg_stat_activity WHERE application_name LIKE 'puni-lease-hold-%'`,
  ]);
  const step = 'list the lease lock holds';
  let parsed: unknown;
  try {
    parsed = JSON.parse(printed);
  } catch (cause) {
    const reason = `it printed no JSON (${describeCause(cause)}): ${printed}`;
    throw new PuniLeaseCommandFailed({
      details: { step, container: server.container, reason },
      cause,
    });
  }
  const holds = listedHolds(parsed);
  if (holds instanceof type.errors) {
    const reason = `it printed no listing: ${holds.summary}`;
    throw new PuniLeaseCommandFailed({ details: { step, container: server.container, reason } });
  }
  const gone = holds.flatMap(({ holder, query }) => {
    const owner = holdOwnerPattern.exec(query)?.[1];
    return owner !== undefined && isGone(owner) ? [holder] : [];
  });
  for (const holder of gone) await endLeaseLockHold(processRunner, server, holder);
  return gone;
}

/** Whether the session holdLeaseLock started for `holder` has taken {@link leaseLockKey}. */
export async function isLeaseLockHeldBy(
  processRunner: PuniDockerRunner,
  server: PuniLeaseServer,
  holder: string,
): Promise<boolean> {
  // A bigint advisory key below 2^32 is recorded with classid 0, its value as objid, objsubid 1.
  const printed = await runPsql(processRunner, server, 'ask who holds the lease lock', [
    `SELECT count(*) > 0 FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid WHERE l.locktype = 'advisory' AND l.granted AND l.classid = 0 AND l.objid = ${String(leaseLockKey)} AND l.objsubid = 1 AND a.application_name = ${sqlText(holder)}`,
  ]);
  return printed === 't';
}

const endHoldStatement = (holder: string): string =>
  `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name = ${sqlText(holder)}`;

/** Ends the session holdLeaseLock started for `holder`, which releases the lock; none is the same. */
export async function endLeaseLockHold(
  processRunner: PuniDockerRunner,
  server: PuniLeaseServer,
  holder: string,
): Promise<void> {
  await runPsql(processRunner, server, 'end the lease lock hold', [endHoldStatement(holder)]);
}

/** Ends that session once this process has ended, however it ended, should it still run. */
export function endLeaseLockHoldWithThisProcess(
  host: Pick<PuniTestServiceHost, 'releaseWithThisProcess'>,
  server: PuniLeaseServer,
  holder: string,
): void {
  const args = psqlArgs(server.container, [endHoldStatement(holder)]);
  host.releaseWithThisProcess(dockerArgvOf(server.target, args));
}
