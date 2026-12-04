import { Database } from 'bun:sqlite';
import type { RunRecords, StoredRunRecord } from '@puni-monorepo/shared-ports';
import type { Pool } from 'pg';

/** A row of `puni_runs`; PostgreSQL's driver answers a BIGINT as a string. */
interface RunRow {
  readonly record: string;
  readonly revision: number | string;
}

/** A lease row: who holds it and until when, a BIGINT a string from PostgreSQL. */
interface LeaseRow {
  readonly lease_holder: string | null;
  readonly lease_until: number | string | null;
}

/** The record text of `row` read back as JSON. */
function storedOf(row: RunRow): StoredRunRecord {
  return { record: JSON.parse(row.record) as unknown, revision: Number(row.revision) };
}

/** The database's instant in epoch milliseconds, in PostgreSQL. */
const databaseNow = '(floor(extract(epoch from clock_timestamp()) * 1000))::bigint';

/** The table both stores keep runs in, in each one's SQL. */
const createTable = `CREATE TABLE IF NOT EXISTS puni_runs (
  run_id TEXT PRIMARY KEY, record TEXT NOT NULL, revision INTEGER NOT NULL,
  lease_holder TEXT, lease_until BIGINT)`;

/**
 * The {@link RunRecords} of a SQLite file through `bun:sqlite`, beside the checkpoints a
 * `BunSqliteCheckpointer` keeps in the same file. Each change is one statement, so two processes
 * on the file never see half a change.
 */
export class BunSqliteRunRecords implements RunRecords {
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
      .run(runId, JSON.stringify(record));
    if (inserted.changes === 1) return Promise.resolve();
    return this.list().then(([held]) =>
      Promise.reject(new Error(`the store already holds the run ${held ?? runId}`)),
    );
  }

  read(runId: string): Promise<StoredRunRecord | undefined> {
    const row = this.#db
      .query<RunRow, [string]>('SELECT record, revision FROM puni_runs WHERE run_id = ?')
      .get(runId);
    return Promise.resolve(row === null ? undefined : storedOf(row));
  }

  replace(runId: string, record: unknown, revision: number): Promise<void> {
    const updated = this.#db
      .query(
        'UPDATE puni_runs SET record = ?, revision = revision + 1 WHERE run_id = ? AND revision = ?',
      )
      .run(JSON.stringify(record), runId, revision);
    if (updated.changes === 1) return Promise.resolve();
    const now = this.#db
      .query<{ revision: number }, [string]>('SELECT revision FROM puni_runs WHERE run_id = ?')
      .get(runId);
    return Promise.reject(
      new Error(
        now === null
          ? `the store holds no run ${runId}`
          : `the run ${runId} is at revision ${String(now.revision)}, not ${String(revision)}: another step changed it`,
      ),
    );
  }

  lease(runId: string, holder: string, now: number, until: number) {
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
      return Promise.reject(new Error(`the store holds no run ${runId}`));
    }
    return Promise.resolve({ heldBy: row.lease_holder, until: Number(row.lease_until) });
  }

  renew(runId: string, holder: string, _now: number, until: number): Promise<boolean> {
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

  /** Closes the file. */
  close(): void {
    this.#db.close();
  }
}

/** The {@link RunRecords} of a PostgreSQL database, over the pool its checkpointer shares. */
export class PostgresRunRecords implements RunRecords {
  readonly #pool: Pool;
  #ready: Promise<unknown> | undefined;

  constructor(pool: Pool) {
    this.#pool = pool;
  }

  /** The table, created on first use. */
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

  /**
   * Creates the run as {@link RunRecords.create} says, the table locked against other writers
   * while it checks that no run is there, so two creates at once never both see it empty.
   */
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
        [runId, JSON.stringify(record)],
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
    if (held !== undefined) throw new Error(`the store already holds the run ${held}`);
  }

  async read(runId: string): Promise<StoredRunRecord | undefined> {
    await this.#table();
    const answer = await this.#pool.query<RunRow>(
      'SELECT record, revision FROM puni_runs WHERE run_id = $1',
      [runId],
    );
    const [row] = answer.rows;
    return row === undefined ? undefined : storedOf(row);
  }

  async replace(runId: string, record: unknown, revision: number): Promise<void> {
    await this.#table();
    const answer = await this.#pool.query(
      'UPDATE puni_runs SET record = $1, revision = revision + 1 WHERE run_id = $2 AND revision = $3',
      [JSON.stringify(record), runId, revision],
    );
    if (answer.rowCount === 1) return;
    const now = await this.read(runId);
    throw new Error(
      now === undefined
        ? `the store holds no run ${runId}`
        : `the run ${runId} is at revision ${String(now.revision)}, not ${String(revision)}: another step changed it`,
    );
  }

  /**
   * Takes the lease as {@link RunRecords.lease} says, by the database's clock rather than the
   * caller's: the lease runs for `until - now` from the database's instant, so hosts whose clocks
   * differ never take a lease another still holds.
   */
  async lease(runId: string, holder: string, now: number, until: number) {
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
      throw new Error(`the store holds no run ${runId}`);
    return { heldBy: row.lease_holder, until: Number(row.lease_until) };
  }

  /**
   * Extends the lease as {@link RunRecords.renew} says, by the database's clock: to `until - now`
   * from the database's instant.
   */
  async renew(runId: string, holder: string, now: number, until: number): Promise<boolean> {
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
