import { type } from 'arktype';
import type { PuniValueOrProblem } from '@puni-monorepo/shared-failures';
import type { PuniNamedErrorBody } from './named-error';
import { problemOf } from './problem-text';

const sessionPolicyRequest = type({
  '+': 'delete',
  lifetimeSeconds: 'number.integer',
  idleTimeoutSeconds: 'number.integer',
});

export type PuniSessionPolicyBody = typeof sessionPolicyRequest.infer;

export function readSessionPolicyRequest(
  received: unknown,
): PuniValueOrProblem<PuniSessionPolicyBody> {
  const request = sessionPolicyRequest(received);
  return request instanceof type.errors ? { problem: problemOf(request) } : { value: request };
}

export const selfGrantLapsed: PuniNamedErrorBody = {
  error: 'self-grant-lapsed',
  error_description:
    'the session went unused in the organization for its idle timeout: sign in again',
};

export const sessionLifetimeEnded: PuniNamedErrorBody = {
  error: 'session-lifetime-ended',
  error_description: "the session is older than the organization's session lifetime: sign in again",
};
