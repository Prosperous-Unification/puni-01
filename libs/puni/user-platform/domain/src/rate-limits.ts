/** At most `max` requests in a window of `window` seconds, which begins at its first request. */
export interface PuniRateRule {
  readonly window: number;
  readonly max: number;
}

/** A counter as one request left it: its count, with that request, and when its window began. */
export interface PuniRateCount {
  readonly count: number;
  readonly windowStart: Date;
}

export type PuniRateAnswer =
  | { readonly outcome: 'admitted' }
  | { readonly outcome: 'limited'; readonly retryAfterSeconds: number };

/** The answer to the request that left the counter at `count`, `at` the time it was counted. */
export function rateAnswerOf(
  { count, windowStart }: PuniRateCount,
  { window, max }: PuniRateRule,
  at: Date,
): PuniRateAnswer {
  if (count <= max) return { outcome: 'admitted' };
  const remainingMs = windowStart.getTime() + window * 1000 - at.getTime();
  return { outcome: 'limited', retryAfterSeconds: Math.max(1, Math.ceil(remainingMs / 1000)) };
}
