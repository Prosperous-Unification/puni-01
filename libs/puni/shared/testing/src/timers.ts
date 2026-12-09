import type { PuniIds, PuniTimers } from '@puni-monorepo/shared-ports';

/** A repeating call beats only on `beat`; a one-off call waits its real delay. */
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
    after(delayMs, call) {
      const timeout = setTimeout(call, delayMs);
      return {
        stop: () => {
          clearTimeout(timeout);
        },
      };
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

export function createCountingIds(): PuniIds {
  let count = 0;
  return {
    unique: () => {
      count += 1;
      return `00000000-0000-4000-8000-${String(count).padStart(12, '0')}`;
    },
  };
}
