import type { Timers } from '@puni-monorepo/shared-ports';

/**
 * The {@link Timers} of this process. A repeating call does not keep the process alive: a
 * command ends when its work does, not when its heartbeat would next beat.
 */
export function createSystemTimers(): Timers {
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
