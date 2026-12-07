import type { PuniTimers } from '@puni-monorepo/shared-ports';

/**
 * The {@link PuniTimers} of this process. A repeating call does not keep the process alive: a
 * command ends when its work does, not when its heartbeat would next beat.
 */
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
