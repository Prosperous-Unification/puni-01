import type { PuniUsagePeriod } from './contract';
import { PuniUsagePeriodRefused } from './failures';

export const instantPattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/u;

/** Milliseconds since the epoch; `NaN` when `spelled` names no instant. */
export function readInstant(spelled: string): number {
  return Date.parse(spelled);
}

/** @throws PuniUsagePeriodRefused for a non-instant, an impossible date or an empty period. */
export function readPeriod(since: string, until: string): PuniUsagePeriod {
  const bounds = [since, until].map((spelled) => {
    const instant = readInstant(spelled);
    // A runtime may read 2026-02-30 as March 2: the instant must spell its own seconds.
    const isCalendar =
      !Number.isNaN(instant) &&
      new Date(instant).toISOString().slice(0, 19) === spelled.slice(0, 19);
    if (!instantPattern.test(spelled) || !isCalendar) {
      throw new PuniUsagePeriodRefused({ details: { problem: `${spelled} is no UTC instant` } });
    }
    return new Date(instant);
  });
  const [start, end] = bounds;
  if (start === undefined || end === undefined || end <= start) {
    throw new PuniUsagePeriodRefused({ details: { problem: `${until} is not after ${since}` } });
  }
  return { since: start.toISOString(), until: end.toISOString() };
}

export function isInPeriod(instant: number, period: PuniUsagePeriod): boolean {
  return instant >= readInstant(period.since) && instant < readInstant(period.until);
}
