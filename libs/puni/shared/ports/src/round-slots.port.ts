/**
 * The rounds a login of this host runs at once, counted across every process of the host: a slot
 * is held by a holder until an instant, and freed when released or when that instant passes.
 */
export interface PuniRoundSlots {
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
export interface PuniPerformedRoundLog {
  append(entry: Readonly<Record<string, unknown>>): Promise<void>;
}

/**
 * Stops a process this host runs. An id alone is not enough: once a process ends, the system can
 * give its id to another, so a process is named by its id and the identity it had then.
 */
export interface PuniProcessStopper {
  /**
   * What tells the process `pid` apart from any later process given the same id, such as when it
   * started; `undefined` when no process has that id.
   */
  identify(pid: number): Promise<string | undefined>;
  /**
   * Stops the process group of `pid` and waits for it to end, when `pid` is still the process
   * `identity` names; a process already gone, or another process now holding the id, is left as
   * it is and is no failure.
   *
   * @throws Error naming the process when it is still running after it was killed.
   */
  stop(pid: number, identity: string): Promise<void>;
}
