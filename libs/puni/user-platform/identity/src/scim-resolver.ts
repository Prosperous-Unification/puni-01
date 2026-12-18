import type { PuniNamedErrorBody } from '@puni-monorepo/user-platform-contracts';
import {
  decideScimAddressChange,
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

/** For the domain of each address, the organization that holds it, verified now. */
export async function domainHoldersOf(
  { domainClaims }: Pick<PuniScimResolverPorts, 'domainClaims'>,
  addresses: readonly string[],
): Promise<(string | undefined)[]> {
  const domainHolders: (string | undefined)[] = [];
  for (const domain of new Set(addresses.map(emailDomainOf))) {
    const claim = domain === undefined ? undefined : await domainClaims.verifiedClaimOf(domain);
    domainHolders.push(claim?.organization);
  }
  return domainHolders;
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
  const domainHolders = await domainHoldersOf({ domainClaims }, [
    userName,
    primaryEmail,
    ...emails,
  ]);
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

/**
 * Why the directory of `organization` may not move a person to `email`, asked in the transaction
 * that writes it, under email:<address> and then organization:<id>. Where it may, the person stays
 * verified, as one it creates there is.
 */
export async function scimAddressChangeRefusal(
  ports: {
    readonly locks: PuniLockPort;
    readonly people: Pick<PuniPersonRepository, 'byEmail'>;
    readonly domainClaims: Pick<PuniDomainClaimRepository, 'verifiedClaimOf'>;
  },
  { organization, email }: { readonly organization: string; readonly email: string },
): Promise<PuniNamedErrorBody | undefined> {
  const taken = await takenAddressRefusal(ports, email);
  if (taken !== undefined) return taken;
  await ports.locks.lock(`organization:${organization}`);
  const domain = emailDomainOf(email);
  const claim = domain === undefined ? undefined : await ports.domainClaims.verifiedClaimOf(domain);
  const decision = decideScimAddressChange({ organization, domainHolder: claim?.organization });
  if (decision.outcome === 'keep-verified') return undefined;
  return { error: decision.error, error_description: decision.reason };
}
