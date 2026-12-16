import { type } from 'arktype';
import type { PuniValueOrProblem } from '@puni-monorepo/shared-failures';
import type { PuniNamedErrorBody } from './named-error';
import { problemOf } from './problem-text';

const rolloutMove = type({ '+': 'delete', state: "'off' | 'available' | 'enforced'" });

/** `null` clears it. */
const graceDateRequest = type({
  '+': 'delete',
  graceDate: type('string.date.iso.parse').or('null'),
});

const reauthenticationRequest = type({ '+': 'delete', password: 'string > 0' });

/** An owner's passkey answer to the options of `/passkey/generate-authenticate-options`, as WebAuthn gives it. */
const recoveryRequest = type({
  '+': 'delete',
  response: {
    id: 'string',
    rawId: 'string',
    response: {
      clientDataJSON: 'string',
      authenticatorData: 'string',
      signature: 'string',
      'userHandle?': 'string',
    },
    'authenticatorAttachment?': "'platform' | 'cross-platform'",
    clientExtensionResults: 'object',
    type: "'public-key'",
  },
});

export type PuniRecoveryRequest = typeof recoveryRequest.infer;

/** The token of the recovery's confirmation mail. */
const recoveryConfirmation = type({ '+': 'delete', token: 'string > 0' });

export type PuniRolloutMove = typeof rolloutMove.infer;
export type PuniGraceDateRequest = typeof graceDateRequest.infer;

export function readRolloutMove(received: unknown): PuniValueOrProblem<PuniRolloutMove> {
  const request = rolloutMove(received);
  return request instanceof type.errors ? { problem: problemOf(request) } : { value: request };
}

export function readGraceDateRequest(received: unknown): PuniValueOrProblem<PuniGraceDateRequest> {
  const request = graceDateRequest(received);
  return request instanceof type.errors ? { problem: problemOf(request) } : { value: request };
}

export function readReauthenticationRequest(
  received: unknown,
): PuniValueOrProblem<typeof reauthenticationRequest.infer> {
  const request = reauthenticationRequest(received);
  return request instanceof type.errors ? { problem: problemOf(request) } : { value: request };
}

export function readRecoveryRequest(received: unknown): PuniValueOrProblem<PuniRecoveryRequest> {
  const request = recoveryRequest(received);
  return request instanceof type.errors ? { problem: problemOf(request) } : { value: request };
}

export function readRecoveryConfirmation(
  received: unknown,
): PuniValueOrProblem<typeof recoveryConfirmation.infer> {
  const request = recoveryConfirmation(received);
  return request instanceof type.errors ? { problem: problemOf(request) } : { value: request };
}

/** An open recovery: until `endsAt` its session may change the organization's SSO settings. */
export interface PuniRecoveryBody {
  readonly organization: string;
  readonly endsAt: string;
}

/** A member and whether they have an identity of the organization's connections yet. */
export interface PuniMemberLinkBody {
  readonly person: string;
  readonly email: string;
  readonly role: 'owner' | 'admin' | 'member';
  readonly isLinked: boolean;
  readonly isPostponed: boolean;
}

export interface PuniRolloutBody {
  readonly organization: string;
  readonly state: PuniRolloutMove['state'];
  readonly graceDate?: string | undefined;
  /** In the admin's view only. */
  readonly members?: readonly PuniMemberLinkBody[] | undefined;
}

/** An organization that asks the person signed in to link their identity of `connection`. */
export interface PuniLinkPromptBody {
  readonly organization: string;
  readonly connection: string;
  readonly graceDate?: string | undefined;
}

/** How a person may prove themself again: their password, or a new sign-in. */
export type PuniReauthenticationWay = 'password' | 'sign-in';

/** Every answer that asks for a re-authentication, with the ways open to that person. */
export type PuniReauthenticationRequiredBody = PuniNamedErrorBody & {
  readonly error: 'reauthentication-required';
  readonly ways: readonly PuniReauthenticationWay[];
};
