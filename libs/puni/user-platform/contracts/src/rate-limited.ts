import { type } from 'arktype';
import type { PuniValueOrProblem } from '@puni-monorepo/shared-failures';

/** The header of a limited answer that says in how many seconds the limit frees up. */
export const retryAfterHeader = 'X-Retry-After';

const rateLimitedBody = type({
  error: "'rate-limited'",
  error_description: 'string > 0',
});

export type PuniRateLimitedBody = typeof rateLimitedBody.infer;

/** One answer for every limit and every address, known or not, so it tells nothing of either. */
export const rateLimited: PuniRateLimitedBody = {
  error: 'rate-limited',
  error_description: 'too many requests; try again after the seconds X-Retry-After names',
};

export function readRateLimitedBody(received: unknown): PuniValueOrProblem<PuniRateLimitedBody> {
  const body = rateLimitedBody(received);
  return body instanceof type.errors ? { problem: body.summary } : { value: body };
}
