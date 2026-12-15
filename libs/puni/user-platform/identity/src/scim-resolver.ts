import type { PuniNamedErrorBody } from '@puni-monorepo/user-platform-contracts';
import {
  decideScimUser,
  emailDomainOf,
  type PuniScimResolution,
} from '@puni-monorepo/user-platform-domain';
import type {
  PuniDomainClaimRepository,
  PuniLockPort,
  PuniMembershipRepository,
  PuniPersonRepository,
} from '@puni-monorepo/user-platform-ports';

export interface PuniScimResolverPorts {
  readonly domainClaims: Pick<PuniDomainClaimRepository, 'verifiedClaimOf'>;
  readonly memberships: Pick<PuniMembershipRepository, 'byKey'>;
  readonly people: Pick<PuniPersonRepository, 'byEmail'>;
}

/** A user as the directory of `organization` sends it. */
export interface PuniScimUser {
  readonly organization: string;
  readonly userName: string;
  /** The address the account would get. */
  readonly primaryEmail: string;
  readonly emails: readonly string[];
}

/**
 * Whom a user that SCIM sends is. Every address it names must be at a verified domain of the
 * organization, and an account that is there already is linked only where its person is a member.
 *
 * The SCIM plugin asks this before its transaction, so it can hold nothing: `takenAddressRefusal`
 * judges a creation again where it is written.
 */
export async function resolveScimUser(
  { domainClaims, memberships, people }: PuniScimResolverPorts,
  { organization, userName, primaryEmail, emails }: PuniScimUser,
): Promise<PuniScimResolution> {
  const domains = new Set([userName, primaryEmail, ...emails].map(emailDomainOf));
  const domainHolders: (string | undefined)[] = [];
  for (const domain of domains) {
    const claim = domain === undefined ? undefined : await domainClaims.verifiedClaimOf(domain);
    domainHolders.push(claim?.organization);
  }
  const owner = await people.byEmail(primaryEmail);
  const membership = owner && (await memberships.byKey({ organization, person: owner.id }));
  return decideScimUser({
    organization,
    domainHolders,
    addressOwner: owner && { id: owner.id, isMember: membership !== undefined },
  });
}

export const takenAddress: PuniNamedErrorBody = {
  error: 'email-address-taken',
  error_description: 'an account was made with this email address at this moment: try again',
};

/**
 * Why no account may be created with `email`, asked in the transaction that creates it. The lock has
 * another creation under way with the address commit first, so of two one is refused by name.
 */
export async function takenAddressRefusal(
  {
    locks,
    people,
  }: { readonly locks: PuniLockPort; readonly people: Pick<PuniPersonRepository, 'byEmail'> },
  email: string,
): Promise<PuniNamedErrorBody | undefined> {
  const address = email.toLowerCase();
  await locks.lock(`email:${address}`);
  return (await people.byEmail(address)) === undefined ? undefined : takenAddress;
}
