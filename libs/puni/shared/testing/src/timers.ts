import type { Timers } from '@puni-monorepo/shared-ports';

/**
 * {@link Timers} that never beat by themselves: `beat` calls every running repeating call once,
 * as if its interval had passed, so a test decides when a heartbeat happens. `running` counts the
 * repeating calls not yet stopped.
 */
export function manualTimers() {
  const beats = new Set<() => void>();
  const timers: Timers = {
    every(_intervalMs, beat) {
      const own = () => {
        beat();
      };
      beats.add(own);
      return { stop: () => beats.delete(own) };
    },
  };
  return {
    timers,
    beat(): void {
      for (const beat of [...beats]) beat();
    },
    running: (): number => beats.size,
  };
}
