import { type } from 'arktype';
import type { PuniValueOrProblem } from '@puni-monorepo/shared-failures';
import { delegationAskedOf, delegationFields, type PuniDelegationAsked } from './delegation-asked';
import { problemOf } from './problem-text';

/** RFC 9449 10: the base64url SHA-256 thumbprint of the device's public key. */
const thumbprint = type(/^[\w-]{43}$/u).describe('a base64url SHA-256 JWK thumbprint');

const deviceRequest = type({
  '+': 'delete',
  dpop_jkt: thumbprint,
  ...delegationFields,
  'host_name?': 'string > 0 | undefined',
});

interface PuniDeviceRequest extends PuniDelegationAsked {
  readonly dpopJkt: string;
  readonly hostName?: string | undefined;
}

export function readDeviceRequest(received: unknown): PuniValueOrProblem<PuniDeviceRequest> {
  const request = deviceRequest(received);
  if (request instanceof type.errors) return { problem: problemOf(request) };
  const asked = delegationAskedOf(request);
  if (asked.value === undefined) return asked;
  return { value: { dpopJkt: request.dpop_jkt, ...asked.value, hostName: request.host_name } };
}

/** A device request as the person who typed its user code sees it before deciding on it. */
export interface PuniDeviceRequestBody {
  readonly userCode: string;
  readonly status: 'pending' | 'approved' | 'denied';
  readonly client?: string | undefined;
  /** The one organization its targets name, where they name one. */
  readonly organization?: string | undefined;
  readonly scopes: readonly string[];
  readonly targets: readonly string[];
  readonly agent?: string | undefined;
  /** Of `agent`, where it is the person's own. */
  readonly agentName?: string | undefined;
  readonly newAgentName?: string | undefined;
  readonly lifetimeSeconds: number;
  /** What the device says it is: nothing checks it, so a page shows it as claimed. */
  readonly claimedHostName?: string | undefined;
}

export interface PuniDeviceDecisionBody {
  readonly status: 'approved' | 'denied';
}
