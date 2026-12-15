import { type } from 'arktype';
import type { PuniValueOrProblem } from '@puni-monorepo/shared-failures';
import type { PuniNamedErrorBody } from './named-error';
import { problemOf } from './problem-text';

const homeRealmRequest = type({ '+': 'delete', email: 'string > 0' });

/** Where an email-first sign-in goes, or why nowhere: the same for every address at one domain. */
export type PuniHomeRealmBody =
  | {
      readonly signIn: 'sso';
      readonly connection: string;
      /** `enforced` where no other way in is left to people at the domain. */
      readonly rollout: 'available' | 'enforced';
    }
  | { readonly signIn: 'any' }
  /** Under enforcement, where no one connection is left for the domain: only its admin can help. */
  | ({ readonly signIn: 'none' } & PuniNamedErrorBody);

const returnAddresses = { callbackUrl: 'string > 0', errorUrl: 'string > 0' } as const;

/** The account's address and password, which prove it before its identity is linked. */
const linkOnlyPasswordRequest = type({
  '+': 'delete',
  email: 'string > 0',
  password: 'string',
  ...returnAddresses,
});

/** The account's address and a social provider linked to it, which proves it at its callback. */
const linkOnlyProviderRequest = type({
  '+': 'delete',
  email: 'string > 0',
  provider: "'google' | 'github' | 'microsoft'",
  ...returnAddresses,
});

export type PuniHomeRealmRequest = typeof homeRealmRequest.infer;
export type PuniLinkOnlyPasswordRequest = typeof linkOnlyPasswordRequest.infer;
export type PuniLinkOnlyProviderRequest = typeof linkOnlyProviderRequest.infer;

export function readHomeRealmRequest(received: unknown): PuniValueOrProblem<PuniHomeRealmRequest> {
  const request = homeRealmRequest(received);
  return request instanceof type.errors ? { problem: problemOf(request) } : { value: request };
}

export function readLinkOnlyPasswordRequest(
  received: unknown,
): PuniValueOrProblem<PuniLinkOnlyPasswordRequest> {
  const request = linkOnlyPasswordRequest(received);
  return request instanceof type.errors ? { problem: problemOf(request) } : { value: request };
}

export function readLinkOnlyProviderRequest(
  received: unknown,
): PuniValueOrProblem<PuniLinkOnlyProviderRequest> {
  const request = linkOnlyProviderRequest(received);
  return request instanceof type.errors ? { problem: problemOf(request) } : { value: request };
}
