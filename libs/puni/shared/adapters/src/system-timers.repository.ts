import type { PuniTimers } from '@puni-monorepo/shared-ports';

/** A repeating call does not keep the process alive; a one-off call does, as a wait must. */
export function createSystemTimers(): PuniTimers {
  return {
    every(intervalMs, beat) {
      const interval = setInterval(beat, intervalMs);
      interval.unref();
      return {
        stop: () => {
          clearInterval(interval);
        },
      };
    },
    after(delayMs, call) {
      const timeout = setTimeout(call, delayMs);
      return {
        stop: () => {
          clearTimeout(timeout);
        },
      };
    },
  };
}
