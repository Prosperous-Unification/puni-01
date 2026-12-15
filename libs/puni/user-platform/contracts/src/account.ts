import { type } from 'arktype';
import type { PuniValueOrProblem } from '@puni-monorepo/shared-failures';
import { problemOf } from './problem-text';

/** The mailed token of a verification, and the account's password, which it needs. */
const emailVerificationRequest = type({
  '+': 'delete',
  token: 'string > 0',
  'password?': 'string',
});

/** The mailed token of a reset and the password it sets. */
const passwordResetRequest = type({
  '+': 'delete',
  token: 'string > 0',
  newPassword: 'string',
});

export type PuniEmailVerificationRequest = typeof emailVerificationRequest.infer;
export type PuniPasswordResetRequest = typeof passwordResetRequest.infer;

export function readEmailVerificationRequest(
  received: unknown,
): PuniValueOrProblem<PuniEmailVerificationRequest> {
  const request = emailVerificationRequest(received);
  return request instanceof type.errors ? { problem: problemOf(request) } : { value: request };
}

export function readPasswordResetRequest(
  received: unknown,
): PuniValueOrProblem<PuniPasswordResetRequest> {
  const request = passwordResetRequest(received);
  return request instanceof type.errors ? { problem: problemOf(request) } : { value: request };
}
