import { type } from 'arktype';
import type { PuniValueOrProblem } from '@puni-monorepo/shared-failures';
import { problemOf } from './problem-text';

/** What a browser sends to add a passkey: its authenticator's answer, as WebAuthn gives it. */
const passkeyRegistrationRequest = type({
  '+': 'delete',
  response: 'object',
  'name?': 'string',
  'createSession?': 'boolean',
});

export type PuniPasskeyRegistrationRequest = typeof passkeyRegistrationRequest.infer;

export function readPasskeyRegistrationRequest(
  received: unknown,
): PuniValueOrProblem<PuniPasskeyRegistrationRequest> {
  const request = passkeyRegistrationRequest(received);
  return request instanceof type.errors ? { problem: problemOf(request) } : { value: request };
}
