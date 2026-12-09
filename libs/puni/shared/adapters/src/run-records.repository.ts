import { Database } from 'bun:sqlite';
import type {
  PuniRunLeaseTerm,
  PuniRunRecords,
  PuniStoredRunRecord,
} from '@puni-monorepo/shared-ports';
import type { Pool } from 'pg';
import { scrubbedFields } from '@puni-monorepo/shared-failures';
import { PuniRunMissing, PuniRunLeaseLost, PuniRunRevisionStale, PuniRunExists } from './failures';

/** PostgreSQL's driver answers a BIGINT as a string. */
interface RunRow {
  readonly record: string;
  readonly revision: number | string;
}

interface LeaseRow {
  readonly lease_holder: string | null;
  readonly lease_until: number | string | null;
}

function storedOf(row: RunRow): PuniStoredRunRecord {
  return { record: JSON.parse(row.record) as unknown, revision: Number(row.revision) };
}

function refusedReplace(
  runId: string,
  revision: number,
  holder: string | undefined,
  now: { readonly revision: number; readonly lease_holder: string | null } | undefined,
): Error {
  if (now === undefined) return new PuniRunMissing({ details: { runId } });
  if (holder !== undefined && now.lease_holder !== holder) {
    return new PuniRunLeaseLost({ details: { holder, runId } });
  }
  return new PuniRunRevisionStale({ details: { runId, stored: now.revision, expected: revision } });
}

/** Epoch milliseconds. */
const databaseNow = '(floor(extract(epoch from clock_timestamp()) * 1000))::bigint';

const createTable = `CREATE TABLE IF NOT EXISTS puni_runs (
  run_id TEXT PRIMARY KEY, record TEXT NOT NULL, revision INTEGER NOT NULL,
  lease_holder TEXT, lease_until BIGINT)`;

/** Each change is one statement, so two processes never see half a change; a record's failure text is scrubbed as it is written. */
export class PuniBunSqliteRunRecords implements PuniRunRecords {
  readonly #db: Database;

  constructor(path: string) {
    this.#db = new Database(path, { create: true, strict: true });
    this.#db.run('PRAGMA busy_timeout = 5000');
    this.#db.run(createTable);
  }

  list(): Promise<readonly string[]> {
    return Promise.resolve(
      this.#db
        .query<{ run_id: string }, []>('SELECT run_id FROM puni_runs ORDER BY run_id')
        .all()
        .map((row) => row.run_id),
    );
  }

  create(runId: string, record: unknown): Promise<void> {
    const inserted = this.#db
      .query(
        `INSERT INTO puni_runs (run_id, record, revision)
          SELECT ?, ?, 1 WHERE NOT EXISTS (SELECT 1 FROM puni_runs)`,
      )
      .run(runId, JSON.stringify(scrubbedFields(record)));
    if (inserted.changes === 1) return Promise.resolve();
    return this.list().then(([held]) =>
      Promise.reject(new PuniRunExists({ details: { runId: held ?? runId } })),
    );
  }

  read(runId: string): Promise<PuniStoredRunRecord | undefined> {
    const row = this.#db
      .query<RunRow, [string]>('SELECT record, revision FROM puni_runs WHERE run_id = ?')
      .get(runId);
    return Promise.resolve(row === null ? undefined : storedOf(row));
  }

  replace(runId: string, record: unknown, revision: number, holder?: string): Promise<void> {
    const updated = this.#db
      .query(
        `UPDATE puni_runs SET record = ?, revision = revision + 1
          WHERE run_id = ? AND revision = ? AND (? IS NULL OR lease_holder = ?)`,
      )
      .run(JSON.stringify(scrubbedFields(record)), runId, revision, holder ?? null, holder ?? null);
    if (updated.changes === 1) return Promise.resolve();
    const now = this.#db
      .query<{ revision: number; lease_holder: string | null }, [string]>(
        'SELECT revision, lease_holder FROM puni_runs WHERE run_id = ?',
      )
      .get(runId);
    return Promise.reject(refusedReplace(runId, revision, holder, now ?? undefined));
  }

  lease(runId: string, { holder, now, until }: PuniRunLeaseTerm) {
    const taken = this.#db
      .query(
        `UPDATE puni_runs SET lease_holder = ?, lease_until = ? WHERE run_id = ?
          AND (lease_holder IS NULL OR lease_holder = ? OR lease_until < ?)`,
      )
      .run(holder, until, runId, holder, now);
    if (taken.changes === 1) return Promise.resolve(undefined);
    const row = this.#db
      .query<LeaseRow, [string]>('SELECT lease_holder, lease_until FROM puni_runs WHERE run_id = ?')
      .get(runId);
    if (row?.lease_holder == null || row.lease_until == null) {
      return Promise.reject(new PuniRunMissing({ details: { runId } }));
    }
    return Promise.resolve({ heldBy: row.lease_holder, until: Number(row.lease_until) });
  }

  renew(runId: string, { holder, until }: PuniRunLeaseTerm): Promise<boolean> {
    const renewed = this.#db
      .query('UPDATE puni_runs SET lease_until = ? WHERE run_id = ? AND lease_holder = ?')
      .run(until, runId, holder);
    return Promise.resolve(renewed.changes === 1);
  }

  release(runId: string, holder: string): Promise<void> {
    this.#db
      .query(
        'UPDATE puni_runs SET lease_holder = NULL, lease_until = NULL WHERE run_id = ? AND lease_holder = ?',
      )
      .run(runId, holder);
    return Promise.resolve();
  }

  close(): void {
    this.#db.close();
  }
}

export class PuniPostgresRunRecords implements PuniRunRecords {
  readonly #pool: Pool;
  #ready: Promise<unknown> | undefined;

  constructor(pool: Pool) {
    this.#pool = pool;
  }

  #table(): Promise<unknown> {
    this.#ready ??= this.#pool.query(createTable);
    return this.#ready;
  }

  async list(): Promise<readonly string[]> {
    await this.#table();
    const answer = await this.#pool.query<{ run_id: string }>(
      'SELECT run_id FROM puni_runs ORDER BY run_id',
    );
    return answer.rows.map((row) => row.run_id);
  }

  /** The table is locked while it checks no run is there, so two creates never both see it empty. */
  async create(runId: string, record: unknown): Promise<void> {
    await this.#table();
    const client = await this.#pool.connect();
    let held: string | undefined;
    try {
      await client.query('BEGIN');
      await client.query('LOCK TABLE puni_runs IN EXCLUSIVE MODE');
      const answer = await client.query<{ run_id: string }>(
        `INSERT INTO puni_runs (run_id, record, revision)
          SELECT $1, $2, 1 WHERE NOT EXISTS (SELECT 1 FROM puni_runs)
          RETURNING run_id`,
        [runId, JSON.stringify(scrubbedFields(record))],
      );
      if (answer.rowCount === 0) {
        const kept = await client.query<{ run_id: string }>('SELECT run_id FROM puni_runs LIMIT 1');
        held = kept.rows[0]?.run_id ?? runId;
      }
      await client.query('COMMIT');
    } catch (cause) {
      await client.query('ROLLBACK');
      throw cause;
    } finally {
      client.release();
    }
    if (held !== undefined) throw new PuniRunExists({ details: { runId: held } });
  }

  async read(runId: string): Promise<PuniStoredRunRecord | undefined> {
    await this.#table();
    const answer = await this.#pool.query<RunRow>(
      'SELECT record, revision FROM puni_runs WHERE run_id = $1',
      [runId],
    );
    const [row] = answer.rows;
    return row === undefined ? undefined : storedOf(row);
  }

  async replace(runId: string, record: unknown, revision: number, holder?: string): Promise<void> {
    await this.#table();
    const answer = await this.#pool.query(
      `UPDATE puni_runs SET record = $1, revision = revision + 1
        WHERE run_id = $2 AND revision = $3 AND ($4::text IS NULL OR lease_holder = $4)`,
      [JSON.stringify(scrubbedFields(record)), runId, revision, holder ?? null],
    );
    if (answer.rowCount === 1) return;
    const now = await this.#pool.query<{ revision: number | string; lease_holder: string | null }>(
      'SELECT revision, lease_holder FROM puni_runs WHERE run_id = $1',
      [runId],
    );
    const [row] = now.rows;
    throw refusedReplace(
      runId,
      revision,
      holder,
      row === undefined ? undefined : { ...row, revision: Number(row.revision) },
    );
  }

  /** By the database's clock, so hosts whose clocks differ never take a held lease. */
  async lease(runId: string, { holder, now, until }: PuniRunLeaseTerm) {
    await this.#table();
    const taken = await this.#pool.query(
      `UPDATE puni_runs SET lease_holder = $1, lease_until = ${databaseNow} + $2
        WHERE run_id = $3 AND (lease_holder IS NULL OR lease_holder = $1 OR lease_until < ${databaseNow})`,
      [holder, until - now, runId],
    );
    if (taken.rowCount === 1) return undefined;
    const answer = await this.#pool.query<LeaseRow>(
      'SELECT lease_holder, lease_until FROM puni_runs WHERE run_id = $1',
      [runId],
    );
    const [row] = answer.rows;
    if (row?.lease_holder == null || row.lease_until == null)
      throw new PuniRunMissing({ details: { runId } });
    return { heldBy: row.lease_holder, until: Number(row.lease_until) };
  }

  async renew(runId: string, { holder, now, until }: PuniRunLeaseTerm): Promise<boolean> {
    await this.#table();
    const renewed = await this.#pool.query(
      `UPDATE puni_runs SET lease_until = ${databaseNow} + $1 WHERE run_id = $2 AND lease_holder = $3`,
      [until - now, runId, holder],
    );
    return renewed.rowCount === 1;
  }

  async release(runId: string, holder: string): Promise<void> {
    await this.#table();
    await this.#pool.query(
      'UPDATE puni_runs SET lease_holder = NULL, lease_until = NULL WHERE run_id = $1 AND lease_holder = $2',
      [runId, holder],
    );
  }
}
