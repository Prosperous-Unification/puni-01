import type { BaseCheckpointSaver } from '@langchain/langgraph-checkpoint';

/**
 * Where LangGraph keeps workflow runs: a SQLite file on this host at an absolute `path`, or a
 * PostgreSQL database at a connection `url` (`postgres://` or `postgresql://`), which a team or
 * several hosts can share. A URL holds a password, so it comes from a secret, never a command line.
 */
export type PuniRunStoreLocation =
  | { readonly kind: 'sqlite'; readonly path: string }
  | { readonly kind: 'postgres'; readonly url: string };

/** A run's record as its store keeps it: the JSON value, and its revision, counted from 1. */
export interface PuniStoredRunRecord {
  readonly record: unknown;
  readonly revision: number;
}

/**
 * The records puni keeps of runs beside LangGraph's checkpoints, by run id: each a JSON value
 * replaced whole at a revision, and a lease one step of the run holds while it runs.
 */
export interface PuniRunRecords {
  /** The ids of every run the store holds, sorted. */
  list(): Promise<readonly string[]>;
  /**
   * Writes the first revision of run `runId`, the only run the store keeps: a store that already
   * keeps a run is refused naming it, checked and written as one step, so of two creates at once
   * one is refused.
   */
  create(runId: string, record: unknown): Promise<void>;
  /** The record of run `runId`, or `undefined` when the store holds none. */
  read(runId: string): Promise<PuniStoredRunRecord | undefined>;
  /**
   * Replaces the record of run `runId` at `revision`, making it `revision + 1`; a record at
   * another revision, which a step it did not see changed, is refused naming both revisions. With
   * `holder`, it is also refused unless `holder` still holds the run's lease, checked in the same
   * write, so a step whose lease another step took writes nothing.
   */
  replace(runId: string, record: unknown, revision: number, holder?: string): Promise<void>;
  /**
   * Takes the lease of run `runId` for `holder` until `until` (epoch milliseconds), when no one
   * else holds an unexpired one; answers the holder and expiry of the lease that stops it, if any.
   */
  lease(
    runId: string,
    holder: string,
    now: number,
    until: number,
  ): Promise<{ readonly heldBy: string; readonly until: number } | undefined>;
  /**
   * Extends `holder`'s lease of run `runId` to `until`, `now` being the instant it is asked at
   * (both epoch milliseconds), answering whether `holder` still held it.
   * Unlike {@link lease}, it never takes back a lease that lapsed: a holder that lost its lease to
   * another step learns so here and stops.
   */
  renew(runId: string, holder: string, now: number, until: number): Promise<boolean>;
  /** Gives back `holder`'s lease of run `runId`, if it still holds it. */
  release(runId: string, holder: string): Promise<void>;
}

/**
 * One try at one round of a task, as {@link PuniRoundJournal} keeps it: the round's execution key,
 * the try's number at that key counted from 1, its entry as JSON, and whether it has finished.
 */
export interface PuniJournalledRoundTry {
  readonly executionKey: string;
  readonly tryNumber: number;
  readonly entry: unknown;
  readonly finished: boolean;
}

/**
 * The journal of the rounds a run's tasks were performed in, beside its record, by run id: a row
 * per try at a round's execution key, written before the round is performed and finished after,
 * so a replayed round finds what was decided and done. Every write is made only while the writer
 * holds the run's lease, checked in the same statement. A finished row is never written again.
 */
export interface PuniRoundJournal {
  /** The tries at `executionKey` of run `runId`, oldest first. */
  tries(runId: string, executionKey: string): Promise<readonly PuniJournalledRoundTry[]>;
  /** Every try of run `runId`, in the order they began. */
  list(runId: string): Promise<readonly PuniJournalledRoundTry[]>;
  /**
   * Adds try `tryNumber` at `executionKey` of run `runId` holding `entry`, answering whether it
   * did: not when `holder` does not hold the run's lease, or that try is already there.
   */
  begin(
    runId: string,
    executionKey: string,
    tryNumber: number,
    entry: unknown,
    holder: string,
  ): Promise<boolean>;
  /**
   * Replaces the entry of the unfinished try `tryNumber` at `executionKey` of run `runId`,
   * finishing it when `finished`, answering whether it did: not when `holder` does not hold the
   * run's lease, or the try is finished or absent.
   */
  write(
    runId: string,
    executionKey: string,
    tryNumber: number,
    entry: unknown,
    finished: boolean,
    holder: string,
  ): Promise<boolean>;
}

/**
 * An open run store: LangGraph's checkpointer over it, puni's records of its runs, the journal
 * of their performed rounds, and a way to close it once done.
 */
export interface PuniRunStore {
  readonly checkpointer: BaseCheckpointSaver;
  /**
   * The checkpointer a step holding the lease as `holder` writes with: in a SQLite store, each
   * checkpoint and pending write is refused unless `holder` still holds the lease of the run
   * (the thread), checked in the same write. A PostgreSQL store answers its checkpointer
   * unfenced: LangGraph's own PostgreSQL checkpointer has no place for the check.
   */
  checkpointerFor(holder: string): BaseCheckpointSaver;
  readonly records: PuniRunRecords;
  readonly journal: PuniRoundJournal;
  close(): Promise<void>;
}

/** The run stores of this host, opened by location. */
export interface PuniRunStores {
  /**
   * The store at `location`, its tables created when absent. A location that cannot be opened is
   * refused naming it, without the password a URL carries.
   */
  open(location: PuniRunStoreLocation): Promise<PuniRunStore>;
}
