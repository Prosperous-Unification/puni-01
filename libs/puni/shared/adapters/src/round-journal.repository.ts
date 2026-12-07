import { Database } from 'bun:sqlite';
import type { PuniJournalledRoundTry, PuniRoundJournal } from '@puni-monorepo/shared-ports';
import type { Pool } from 'pg';

/** A row of `puni_round_journal`; PostgreSQL's driver answers a BIGINT as a string. */
interface JournalRow {
  readonly execution_key: string;
  readonly try_number: number | string;
  readonly entry: string;
  readonly finished: number | boolean;
}

/** The table both stores keep the round journal in, in each one's SQL. */
const createJournal = `CREATE TABLE IF NOT EXISTS puni_round_journal (
  run_id TEXT NOT NULL, execution_key TEXT NOT NULL, try_number INTEGER NOT NULL,
  entry TEXT NOT NULL, finished INTEGER NOT NULL, began BIGINT NOT NULL,
  PRIMARY KEY (run_id, execution_key, try_number))`;

/** `row` as the journal answers it. */
function roundOf(row: JournalRow): PuniJournalledRoundTry {
  return {
    executionKey: row.execution_key,
    tryNumber: Number(row.try_number),
    entry: JSON.parse(row.entry) as unknown,
    finished: row.finished === true || Number(row.finished) === 1,
  };
}

/**
 * The {@link PuniRoundJournal} of a SQLite file through `bun:sqlite`, in the file that keeps the
 * run's record: every write is one statement that also checks the writer holds the run's lease.
 */
export class PuniBunSqliteRoundJournal implements PuniRoundJournal {
  readonly #db: Database;

  /** The journal in the SQLite file at `path`, whose `puni_runs` holds the leases it checks. */
  constructor(path: string) {
    this.#db = new Database(path, { create: true, strict: true });
    this.#db.run('PRAGMA busy_timeout = 5000');
    this.#db.run(createJournal);
  }

  /** Closes the file. */
  close(): void {
    this.#db.close();
  }

  tries(runId: string, executionKey: string): Promise<readonly PuniJournalledRoundTry[]> {
    return Promise.resolve(
      this.#db
        .query<JournalRow, [string, string]>(
          `SELECT execution_key, try_number, entry, finished FROM puni_round_journal
            WHERE run_id = ? AND execution_key = ? ORDER BY try_number`,
        )
        .all(runId, executionKey)
        .map(roundOf),
    );
  }

  list(runId: string): Promise<readonly PuniJournalledRoundTry[]> {
    return Promise.resolve(
      this.#db
        .query<JournalRow, [string]>(
          `SELECT execution_key, try_number, entry, finished FROM puni_round_journal
            WHERE run_id = ? ORDER BY began, execution_key, try_number`,
        )
        .all(runId)
        .map(roundOf),
    );
  }

  begin(
    runId: string,
    executionKey: string,
    tryNumber: number,
    entry: unknown,
    holder: string,
  ): Promise<boolean> {
    const added = this.#db
      .query(
        `INSERT OR IGNORE INTO puni_round_journal
          (run_id, execution_key, try_number, entry, finished, began)
          SELECT ?, ?, ?, ?, 0, (SELECT COUNT(*) FROM puni_round_journal WHERE run_id = ?)
          WHERE EXISTS (SELECT 1 FROM puni_runs WHERE run_id = ? AND lease_holder = ?)`,
      )
      .run(runId, executionKey, tryNumber, JSON.stringify(entry), runId, runId, holder);
    return Promise.resolve(added.changes === 1);
  }

  write(
    runId: string,
    executionKey: string,
    tryNumber: number,
    entry: unknown,
    finished: boolean,
    holder: string,
  ): Promise<boolean> {
    const written = this.#db
      .query(
        `UPDATE puni_round_journal SET entry = ?, finished = ?
          WHERE run_id = ? AND execution_key = ? AND try_number = ? AND finished = 0
          AND EXISTS (SELECT 1 FROM puni_runs WHERE run_id = ? AND lease_holder = ?)`,
      )
      .run(JSON.stringify(entry), finished ? 1 : 0, runId, executionKey, tryNumber, runId, holder);
    return Promise.resolve(written.changes === 1);
  }
}

/** The {@link PuniRoundJournal} of a PostgreSQL database, over the pool its run records share. */
export class PuniPostgresRoundJournal implements PuniRoundJournal {
  readonly #pool: Pool;
  #ready: Promise<unknown> | undefined;

  constructor(pool: Pool) {
    this.#pool = pool;
  }

  /** The table, created on first use. */
  #table(): Promise<unknown> {
    this.#ready ??= this.#pool.query(createJournal);
    return this.#ready;
  }

  async tries(runId: string, executionKey: string): Promise<readonly PuniJournalledRoundTry[]> {
    await this.#table();
    const answer = await this.#pool.query<JournalRow>(
      `SELECT execution_key, try_number, entry, finished FROM puni_round_journal
        WHERE run_id = $1 AND execution_key = $2 ORDER BY try_number`,
      [runId, executionKey],
    );
    return answer.rows.map(roundOf);
  }

  async list(runId: string): Promise<readonly PuniJournalledRoundTry[]> {
    await this.#table();
    const answer = await this.#pool.query<JournalRow>(
      `SELECT execution_key, try_number, entry, finished FROM puni_round_journal
        WHERE run_id = $1 ORDER BY began, execution_key, try_number`,
      [runId],
    );
    return answer.rows.map(roundOf);
  }

  async begin(
    runId: string,
    executionKey: string,
    tryNumber: number,
    entry: unknown,
    holder: string,
  ): Promise<boolean> {
    await this.#table();
    const added = await this.#pool.query(
      `INSERT INTO puni_round_journal (run_id, execution_key, try_number, entry, finished, began)
        SELECT $1, $2, $3, $4, 0, (SELECT COUNT(*) FROM puni_round_journal WHERE run_id = $1)
        WHERE EXISTS (SELECT 1 FROM puni_runs WHERE run_id = $1 AND lease_holder = $5)
        ON CONFLICT DO NOTHING`,
      [runId, executionKey, tryNumber, JSON.stringify(entry), holder],
    );
    return added.rowCount === 1;
  }

  async write(
    runId: string,
    executionKey: string,
    tryNumber: number,
    entry: unknown,
    finished: boolean,
    holder: string,
  ): Promise<boolean> {
    await this.#table();
    const written = await this.#pool.query(
      `UPDATE puni_round_journal SET entry = $1, finished = $2
        WHERE run_id = $3 AND execution_key = $4 AND try_number = $5 AND finished = 0
        AND EXISTS (SELECT 1 FROM puni_runs WHERE run_id = $3 AND lease_holder = $6)`,
      [JSON.stringify(entry), finished ? 1 : 0, runId, executionKey, tryNumber, holder],
    );
    return written.rowCount === 1;
  }
}
