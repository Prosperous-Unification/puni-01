import { type } from 'arktype';
import type { PuniValueOrProblem } from '@puni-monorepo/shared-failures';

/**
 * The body of every refusal an auth route answers, in the shape RFC 6749 fixes for the token
 * endpoint, so a client reads one shape everywhere. Clients branch on `error`, never on the text.
 */
export const namedErrorBody = type({
  error: /^[a-z][a-z0-9]*(?:[-_][a-z0-9]+)*$/,
  error_description: 'string > 0',
});

export type PuniNamedErrorBody = typeof namedErrorBody.infer;

export function readNamedErrorBody(received: unknown): PuniValueOrProblem<PuniNamedErrorBody> {
  const body = namedErrorBody(received);
  return body instanceof type.errors ? { problem: body.summary } : { value: body };
}
