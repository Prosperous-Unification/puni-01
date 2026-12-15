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
