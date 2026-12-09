import type { PuniClock } from '@puni-monorepo/shared-ports';

export interface PuniIdeaTodayRequirements {
  readonly clock: PuniClock;
}

/** Today in UTC as YYYY-MM-DD: the day `puni navigator idea due` judges by unless told another. */
export function createIdeaToday({ clock }: PuniIdeaTodayRequirements): () => string {
  return () => clock.now().toISOString().slice(0, 10);
}
