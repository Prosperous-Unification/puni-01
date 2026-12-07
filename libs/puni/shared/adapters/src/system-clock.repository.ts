import type { PuniClock } from '@puni-monorepo/shared-ports';

/** The {@link PuniClock} of this machine. */
export function createSystemClock(): PuniClock {
  return { now: () => new Date() };
}
