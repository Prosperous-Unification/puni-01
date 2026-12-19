import type { PuniTimers } from '@puni-monorepo/shared-ports';
import type { PuniAuthWaits } from './contract';

export interface PuniAuthWaitsRequirements {
  readonly timers: PuniTimers;
}

export function createAuthWaits({ timers }: PuniAuthWaitsRequirements): PuniAuthWaits {
  return {
    waitSeconds: (seconds) =>
      new Promise((resolve) => {
        timers.after(seconds * 1000, resolve);
      }),
  };
}
