import type { BaseCheckpointSaver } from '@langchain/langgraph-checkpoint';

/**
 * Where LangGraph keeps workflow runs: a SQLite file on this host at an absolute `path`, or a
 * PostgreSQL database at a connection `url` (`postgres://` or `postgresql://`), which a team or
 * several hosts can share. A URL holds a password, so it comes from a secret, never a command line.
 */
export type RunStoreLocation =
  | { readonly kind: 'sqlite'; readonly path: string }
  | { readonly kind: 'postgres'; readonly url: string };

/** An open run store: LangGraph's checkpointer over it, and a way to close it once done. */
export interface RunStore {
  readonly checkpointer: BaseCheckpointSaver;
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
