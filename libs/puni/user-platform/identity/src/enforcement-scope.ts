import type { PuniNamedErrorBody } from '@puni-monorepo/user-platform-contracts';
import { emailDomainOf } from '@puni-monorepo/user-platform-domain';
import type {
  PuniDomainClaim,
  PuniDomainClaimRepository,
  PuniRolloutRepository,
} from '@puni-monorepo/user-platform-ports';

export interface PuniEnforcementScopePorts {
  readonly domainClaims: Pick<PuniDomainClaimRepository, 'verifiedClaimOf'>;
  readonly rollouts: Pick<PuniRolloutRepository, 'stateOf'>;
}

interface PuniRolloutAtDomain {
  readonly claim: PuniDomainClaim;
  readonly state: 'available' | 'enforced';
}

/** The verified claim of the domain of `address` and its organization's rollout, unless that is off. */
export async function rolloutAtDomainOf(
  { domainClaims, rollouts }: PuniEnforcementScopePorts,
  address: string,
): Promise<PuniRolloutAtDomain | undefined> {
  const domain = emailDomainOf(address.toLowerCase());
  const claim = domain === undefined ? undefined : await domainClaims.verifiedClaimOf(domain);
  if (claim === undefined) return undefined;
  const state = await rollouts.stateOf(claim.organization);
  return state === 'off' ? undefined : { claim, state };
}

/** The verified claim of the domain of `address`, where its organization enforces SSO. */
export async function enforcingClaimOf(
  ports: PuniEnforcementScopePorts,
  address: string,
): Promise<PuniDomainClaim | undefined> {
  const rollout = await rolloutAtDomainOf(ports, address);
  return rollout?.state === 'enforced' ? rollout.claim : undefined;
}

/**
 * Why a sign-in or sign-up for `address` other than through an identity provider is refused: the
 * organization holding its domain enforces SSO, which holds everywhere, not only there.
 */
export async function enforcementRefusal(
  ports: PuniEnforcementScopePorts,
  address: string,
): Promise<PuniNamedErrorBody | undefined> {
  const claim = await enforcingClaimOf(ports, address);
  if (claim === undefined) return undefined;
  return {
    error: 'sso-required',
    error_description: `the organization that holds ${claim.domain} lets people there in only through its identity provider: sign in there, or link your account by the link-only sign-in`,
  };
}
