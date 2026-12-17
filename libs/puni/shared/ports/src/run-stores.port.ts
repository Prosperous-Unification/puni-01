import type { BaseCheckpointSaver } from '@langchain/langgraph-checkpoint';

/** A URL holds a password, so it comes from a secret, never a command line. */
export type PuniRunStoreLocation =
  | { readonly kind: 'sqlite'; readonly path: string }
  | { readonly kind: 'postgres'; readonly url: string };

export interface PuniStoredRunRecord {
  readonly record: unknown;
  readonly revision: number;
}

/** Held by `holder` through `until` inclusive, starting at `now`, in milliseconds since the epoch. */
export interface PuniRunLeaseTerm {
  readonly holder: string;
  readonly now: number;
  readonly until: number;
}

export interface PuniRunRecords {
  list(): Promise<readonly string[]>;
  create(runId: string, record: unknown): Promise<void>;
  read(runId: string): Promise<PuniStoredRunRecord | undefined>;
  /** Call after matching the caller to the recorded starter. The first request survives every checkpoint replacement. */
  requestStop(
    runId: string,
    request: { readonly at: string; readonly reason: string },
  ): Promise<void>;
  /** A waiter can observe a stop while it holds the lease. Supplying a displaced holder raises a lease error. */
  stopRequest(
    runId: string,
    holder?: string,
  ): Promise<{ readonly at: string; readonly reason: string } | undefined>;
  /** Orders a synchronous write or dispatch against cancellation and handoff under the row lock.
   * Returns the retained stop instead of invoking the callback when cancellation won. */
  dispatch(
    runId: string,
    holder: string,
    apply: () => void,
  ): ReturnType<PuniRunRecords['stopRequest']>;
  /** Atomically hands off an unstopped run. A pending stop stays with the current holder to finalize. */
  releaseIfRunning(runId: string, holder: string): Promise<boolean>;
  replace(runId: string, record: unknown, revision: number, holder?: string): Promise<void>;
  lease(
    runId: string,
    lease: PuniRunLeaseTerm,
  ): Promise<{ readonly heldBy: string; readonly until: number } | undefined>;
  /** Never takes back a lapsed lease: a holder that lost it learns so here and stops. */
  renew(runId: string, lease: PuniRunLeaseTerm): Promise<boolean>;
  release(runId: string, holder: string): Promise<void>;
}

export interface PuniJournalledRoundTry {
  readonly executionKey: string;
  readonly tryNumber: number;
  readonly entry: unknown;
  readonly finished: boolean;
}

/** Written before a round and finished after, so a replay finds what was done; fenced by the lease. */
export interface PuniRoundJournal {
  tries(runId: string, executionKey: string): Promise<readonly PuniJournalledRoundTry[]>;
  list(runId: string): Promise<readonly PuniJournalledRoundTry[]>;
  begin(
    runId: string,
    entry: Omit<PuniJournalledRoundTry, 'finished'> & { readonly holder: string },
  ): Promise<boolean>;
  write(
    runId: string,
    entry: Omit<PuniJournalledRoundTry, 'finished'> & {
      readonly finished?: boolean;
      readonly holder: string;
    },
  ): Promise<boolean>;
}

export interface PuniRunStore {
  readonly checkpointer: BaseCheckpointSaver;
  /** Fenced by `holder`'s lease in SQLite only: LangGraph's PostgreSQL checkpointer has no place for it. */
  checkpointerFor(holder: string): BaseCheckpointSaver;
  readonly records: PuniRunRecords;
  readonly journal: PuniRoundJournal;
  close(): Promise<void>;
}

export interface PuniRunStores {
  open(location: PuniRunStoreLocation): Promise<PuniRunStore>;
}
