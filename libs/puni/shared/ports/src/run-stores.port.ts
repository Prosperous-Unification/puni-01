import type { BaseCheckpointSaver } from '@langchain/langgraph-checkpoint';

/**
 * Where LangGraph keeps workflow runs: a SQLite file on this host at an absolute `path`, or a
 * PostgreSQL database at a connection `url` (`postgres://` or `postgresql://`), which a team or
 * several hosts can share. A URL holds a password, so it comes from a secret, never a command line.
 */
export type RunStoreLocation =
  | { readonly kind: 'sqlite'; readonly path: string }
  | { readonly kind: 'postgres'; readonly url: string };

/** A run's record as its store keeps it: the JSON value, and its revision, counted from 1. */
export interface StoredRunRecord {
  readonly record: unknown;
  readonly revision: number;
}

/**
 * The records puni keeps of runs beside LangGraph's checkpoints, by run id: each a JSON value
 * replaced whole at a revision, and a lease one step of the run holds while it runs.
 */
export interface RunRecords {
  /** The ids of every run the store holds, sorted. */
  list(): Promise<readonly string[]>;
  /** Writes the first revision of run `runId`; a run already there is refused naming it. */
  create(runId: string, record: unknown): Promise<void>;
  /** The record of run `runId`, or `undefined` when the store holds none. */
  read(runId: string): Promise<StoredRunRecord | undefined>;
  /**
   * Replaces the record of run `runId` at `revision`, making it `revision + 1`; a record at
   * another revision, which a step it did not see changed, is refused naming both revisions.
   */
  replace(runId: string, record: unknown, revision: number): Promise<void>;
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
  /** Gives back `holder`'s lease of run `runId`, if it still holds it. */
  release(runId: string, holder: string): Promise<void>;
}

/**
 * An open run store: LangGraph's checkpointer over it, puni's records of its runs, and a way to
 * close it once done.
 */
export interface RunStore {
  readonly checkpointer: BaseCheckpointSaver;
  readonly records: RunRecords;
  close(): Promise<void>;
}

/** The run stores of this host, opened by location. */
export interface RunStores {
  /**
   * The store at `location`, its tables created when absent. A location that cannot be opened is
   * refused naming it, without the password a URL carries.
   */
  open(location: RunStoreLocation): Promise<RunStore>;
}
