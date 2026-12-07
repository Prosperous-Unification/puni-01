import type { PuniClock } from '@puni-monorepo/shared-ports';

export function createSystemClock(): PuniClock {
  return { now: () => new Date() };
}
