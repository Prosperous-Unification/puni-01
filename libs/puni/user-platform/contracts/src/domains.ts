import { type } from 'arktype';
import type { PuniValueOrProblem } from '@puni-monorepo/shared-failures';
import { problemOf } from './problem-text';
import { domainName } from './sso';

/** Leaves room for the challenge's own name, `_puni-challenge.` before it, within 253 bytes. */
const claimedDomain = domainName.narrow(
  (name, context) => name.length <= 237 || context.mustBe('a domain of at most 237 characters'),
);

const domainClaimRequest = type({ '+': 'delete', domain: claimedDomain });

export function readDomainClaimRequest(
  received: unknown,
): PuniValueOrProblem<typeof domainClaimRequest.infer> {
  const request = domainClaimRequest(received);
  return request instanceof type.errors ? { problem: problemOf(request) } : { value: request };
}

export interface PuniDomainClaimBody {
  readonly domain: string;
  readonly state: 'pending' | 'verified' | 'lapsed';
  /** The TXT record's value, published at `recordName`. */
  readonly challenge: string;
  readonly recordName: string;
  readonly missingSince?: string | undefined;
}

/** An automatic join never makes an owner. */
const joinPolicyRequest = type({ '+': 'delete', mode: "'invite-only' | 'request-to-join'" }).or({
  '+': 'delete',
  mode: "'automatic'",
  defaultRole: "'admin' | 'member'",
});

export type PuniJoinPolicyRequest = typeof joinPolicyRequest.infer;

export function readJoinPolicyRequest(
  received: unknown,
): PuniValueOrProblem<PuniJoinPolicyRequest> {
  const request = joinPolicyRequest(received);
  return request instanceof type.errors ? { problem: problemOf(request) } : { value: request };
}

export type PuniJoinPolicyBody = PuniJoinPolicyRequest & { readonly domain: string };

export interface PuniJoinRequestBody {
  readonly id: string;
  readonly organization: string;
  readonly person: string;
  readonly state: 'open' | 'approved' | 'refused';
}
