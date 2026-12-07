/** A repeating call that {@link PuniTimers.every} started, stopped once with `stop`. */
export interface PuniRepeatingCall {
  stop(): void;
}

/** Calls made later, on the host's schedule. */
export interface PuniTimers {
  /** Calls `beat` every `intervalMs` milliseconds until the answer is stopped. */
  every(intervalMs: number, beat: () => void): PuniRepeatingCall;
}
