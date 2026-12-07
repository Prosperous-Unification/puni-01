import type { PuniTimers } from '@puni-monorepo/shared-ports';

/** A repeating call does not keep the process alive. */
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
  };
}
