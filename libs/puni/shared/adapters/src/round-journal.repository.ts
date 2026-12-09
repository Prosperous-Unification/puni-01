import { Database } from 'bun:sqlite';
import type { PuniJournalledRoundTry, PuniRoundJournal } from '@puni-monorepo/shared-ports';

type PuniRoundJournalBegun = Parameters<PuniRoundJournal['begin']>[1];
type PuniRoundJournalWritten = Parameters<PuniRoundJournal['write']>[1];
import type { Pool } from 'pg';
import { scrubbedFields } from '@puni-monorepo/shared-failures';

/** PostgreSQL's driver answers a BIGINT as a string. */
interface JournalRow {
  readonly execution_key: string;
  readonly try_number: number | string;
  readonly entry: string;
  readonly finished: number | boolean;
}

const createJournal = `CREATE TABLE IF NOT EXISTS puni_round_journal (
  run_id TEXT NOT NULL, execution_key TEXT NOT NULL, try_number INTEGER NOT NULL,
  entry TEXT NOT NULL, finished INTEGER NOT NULL, began BIGINT NOT NULL,
  PRIMARY KEY (run_id, execution_key, try_number))`;

function roundOf(row: JournalRow): PuniJournalledRoundTry {
  return {
    executionKey: row.execution_key,
    tryNumber: Number(row.try_number),
    entry: JSON.parse(row.entry) as unknown,
    finished: row.finished === true || Number(row.finished) === 1,
  };
}

/** Every write is one statement that also checks the writer holds the run's lease; an entry's failure text is scrubbed as it is written. */
export class PuniBunSqliteRoundJournal implements PuniRoundJournal {
  readonly #db: Database;

  constructor(path: string) {
    this.#db = new Database(path, { create: true, strict: true });
    this.#db.run('PRAGMA busy_timeout = 5000');
    this.#db.run(createJournal);
  }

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
    { executionKey, tryNumber, entry, holder }: PuniRoundJournalBegun,
  ): Promise<boolean> {
    const added = this.#db
      .query(
        `INSERT OR IGNORE INTO puni_round_journal
          (run_id, execution_key, try_number, entry, finished, began)
          SELECT ?, ?, ?, ?, 0, (SELECT COUNT(*) FROM puni_round_journal WHERE run_id = ?)
          WHERE EXISTS (SELECT 1 FROM puni_runs WHERE run_id = ? AND lease_holder = ?)`,
      )
      .run(
        runId,
        executionKey,
        tryNumber,
        JSON.stringify(scrubbedFields(entry)),
        runId,
        runId,
        holder,
      );
    return Promise.resolve(added.changes === 1);
  }

  write(
    runId: string,
    { executionKey, tryNumber, entry, finished = false, holder }: PuniRoundJournalWritten,
  ): Promise<boolean> {
    const written = this.#db
      .query(
        `UPDATE puni_round_journal SET entry = ?, finished = ?
          WHERE run_id = ? AND execution_key = ? AND try_number = ? AND finished = 0
          AND EXISTS (SELECT 1 FROM puni_runs WHERE run_id = ? AND lease_holder = ?)`,
      )
      .run(
        JSON.stringify(scrubbedFields(entry)),
        finished ? 1 : 0,
        runId,
        executionKey,
        tryNumber,
        runId,
        holder,
      );
    return Promise.resolve(written.changes === 1);
  }
}

export class PuniPostgresRoundJournal implements PuniRoundJournal {
  readonly #pool: Pool;
  #ready: Promise<unknown> | undefined;

  constructor(pool: Pool) {
    this.#pool = pool;
  }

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
    { executionKey, tryNumber, entry, holder }: PuniRoundJournalBegun,
  ): Promise<boolean> {
    await this.#table();
    const added = await this.#pool.query(
      `INSERT INTO puni_round_journal (run_id, execution_key, try_number, entry, finished, began)
        SELECT $1, $2, $3, $4, 0, (SELECT COUNT(*) FROM puni_round_journal WHERE run_id = $1)
        WHERE EXISTS (SELECT 1 FROM puni_runs WHERE run_id = $1 AND lease_holder = $5)
        ON CONFLICT DO NOTHING`,
      [runId, executionKey, tryNumber, JSON.stringify(scrubbedFields(entry)), holder],
    );
    return added.rowCount === 1;
  }

  async write(
    runId: string,
    { executionKey, tryNumber, entry, finished = false, holder }: PuniRoundJournalWritten,
  ): Promise<boolean> {
    await this.#table();
    const written = await this.#pool.query(
      `UPDATE puni_round_journal SET entry = $1, finished = $2
        WHERE run_id = $3 AND execution_key = $4 AND try_number = $5 AND finished = 0
        AND EXISTS (SELECT 1 FROM puni_runs WHERE run_id = $3 AND lease_holder = $6)`,
      [
        JSON.stringify(scrubbedFields(entry)),
        finished ? 1 : 0,
        runId,
        executionKey,
        tryNumber,
        holder,
      ],
    );
    return written.rowCount === 1;
  }
}
