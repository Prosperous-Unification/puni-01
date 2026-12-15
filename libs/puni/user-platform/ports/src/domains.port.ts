import type { PuniOrganizationRole } from '@puni-monorepo/user-platform-domain';

/** Several organizations may claim one domain; at most one claim of it is verified. */
export interface PuniDomainClaimKey {
  readonly organization: string;
  /** In lower case, without a final dot. */
  readonly domain: string;
}

export interface PuniDomainClaim extends PuniDomainClaimKey {
  /** The value its DNS TXT record must hold. */
  readonly challenge: string;
  readonly state: 'pending' | 'verified' | 'lapsed';
  /** When a check first missed the record of a verified domain; absent while it is found. */
  readonly missingSince?: Date | undefined;
  /** The connection that home realm discovery sends people at the domain to, where one is named. */
  readonly discoveryConnection?: string | undefined;
}

export interface PuniDomainClaimRepository {
  add(claim: PuniDomainClaim): Promise<void>;
  byKey(key: PuniDomainClaimKey): Promise<PuniDomainClaim | undefined>;
  ofOrganization(organization: string): Promise<readonly PuniDomainClaim[]>;
  /** The claim of exactly `domain`: a subdomain is a domain of its own. */
  verifiedClaimOf(domain: string): Promise<PuniDomainClaim | undefined>;
  /** Every organization's verified claims, for the daily check. */
  verifiedClaims(): Promise<readonly PuniDomainClaim[]>;
  /** Rejects when it would verify a domain that another organization holds. */
  replace(claim: PuniDomainClaim): Promise<void>;
  nameDiscoveryConnection(
    named: PuniDomainClaimKey & { readonly connection: string },
  ): Promise<void>;
  /** Names no connection where `connection` was named. */
  forgetDiscoveryConnection(connection: string): Promise<void>;
}

/** How an account with a verified email at the domain joins the organization that holds it. */
export type PuniJoinPolicy = PuniDomainClaimKey &
  (
    | { readonly mode: 'invite-only' | 'request-to-join' }
    | { readonly mode: 'automatic'; readonly defaultRole: PuniOrganizationRole }
  );

export interface PuniJoinPolicyRepository {
  /** Absent until an admin sets one, which means invite only. */
  byKey(key: PuniDomainClaimKey): Promise<PuniJoinPolicy | undefined>;
  /** Adds the domain's policy or takes the place of the one it has. */
  set(policy: PuniJoinPolicy): Promise<void>;
}

/** A person's request to join an organization, which an owner or admin approves or refuses. */
export interface PuniJoinRequest {
  readonly id: string;
  readonly organization: string;
  readonly person: string;
  readonly state: 'open' | 'approved' | 'refused';
  readonly decidedBy?: string | undefined;
  readonly decidedAt?: Date | undefined;
}

export interface PuniJoinRequestRepository {
  /** Rejects where the person has an open request in the organization already. */
  add(request: PuniJoinRequest): Promise<void>;
  byId(id: string): Promise<PuniJoinRequest | undefined>;
  openOf(key: {
    readonly organization: string;
    readonly person: string;
  }): Promise<PuniJoinRequest | undefined>;
  openOfOrganization(organization: string): Promise<readonly PuniJoinRequest[]>;
  /** Writes the decision on the request whatever its state. */
  decide(
    decision: Pick<PuniJoinRequest, 'id' | 'decidedBy' | 'decidedAt'> & {
      readonly state: 'approved' | 'refused';
    },
  ): Promise<void>;
}
