import type { PuniTimers } from '@puni-monorepo/shared-ports';

export function createManualTimers() {
  const beats = new Set<() => void>();
  const timers: PuniTimers = {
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
