/** A repeating call that {@link Timers.every} started, stopped once with `stop`. */
export interface RepeatingCall {
  stop(): void;
}

/** Calls made later, on the host's schedule. */
export interface Timers {
  /** Calls `beat` every `intervalMs` milliseconds until the answer is stopped. */
  every(intervalMs: number, beat: () => void): RepeatingCall;
}
