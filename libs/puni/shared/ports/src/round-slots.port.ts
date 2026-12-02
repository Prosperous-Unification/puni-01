/**
 * The rounds a login of this host runs at once, counted across every process of the host: a slot
 * is held by a holder until an instant, and freed when released or when that instant passes.
 */
export interface RoundSlots {
  /**
   * Takes a slot of `login` for `holder` until `until` (epoch milliseconds), when fewer than
   * `limit` unexpired slots are held at `now`; answers whether it did.
   */
  acquire(
    login: string,
    limit: number,
    holder: string,
    now: number,
    until: number,
  ): Promise<boolean>;
  /**
   * Extends `holder`'s slot of `login` to `until`, answering whether `holder` still held it; a
   * slot that lapsed is not taken back, since another holder may have it.
   */
  renew(login: string, holder: string, until: number): Promise<boolean>;
  /** Frees `holder`'s slot of `login`. */
  release(login: string, holder: string): Promise<void>;
}

/** What a performed round did, appended to this host's log of rounds so it outlives any run's store. */
export interface PerformanceLog {
  append(entry: Readonly<Record<string, unknown>>): Promise<void>;
}

/** Stops a process this host runs, by id; one already gone is no failure. */
export interface ProcessStopper {
  stop(pid: number): Promise<void>;
}
