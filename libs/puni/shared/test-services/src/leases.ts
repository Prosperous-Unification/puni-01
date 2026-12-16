import { type } from 'arktype';
import { describeCause } from '@puni-monorepo/shared-failures';
import type { PuniClock, PuniFileSystem, PuniIds, PuniTestServiceHost } from './contract';
import { dockerArgvOf, type PuniDockerRunner, runDocker } from './docker';
import {
  PuniLeaseCommandFailed,
  PuniLeaseCommentUnreadable,
  PuniLeaseNameRefused,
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

/** One psql session in `container`, stopping at its first error. */
function psqlArgs(container: string, statements: readonly string[]): string[] {
  return [
    'exec',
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
    const reason =
      answer.stderr === '' ? `it exited with ${String(answer.exitCode)}` : answer.stderr;
    throw new PuniLeaseCommandFailed({ details: { step, container: server.container, reason } });
  }
  return answer.stdout;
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

/** Moves the expiry of `lease` ahead by rewriting its comment; a lease already dropped is an error. */
export async function renewLease(
  ports: { readonly processRunner: PuniDockerRunner; readonly clock: PuniClock },
  server: PuniLeaseServer,
  lease: PuniServiceLease,
): Promise<PuniServiceLease> {
  const renewed = { ...lease, expires: expiryFrom(ports.clock) };
  const database = requireLeaseDatabase(lease.database);
  await runPsql(ports.processRunner, server, `renew the lease database ${database}`, [
    `COMMENT ON DATABASE ${database} IS ${sqlText(commentOf(renewed))}`,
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

export function releaseLeaseWithThisProcess(
  host: PuniTestServiceHost,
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
  const each = `json_build_object('database', datname, 'comment', shobj_description(oid, 'pg_database'))`;
  const printed = await runPsql(processRunner, server, 'list the lease databases', [
    takeLock,
    `SELECT coalesce(json_agg(${each} ORDER BY datname), '[]') FROM pg_database WHERE datname ~ ${sqlText(leaseDatabasePattern.source)}`,
    releaseLock,
  ]);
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
