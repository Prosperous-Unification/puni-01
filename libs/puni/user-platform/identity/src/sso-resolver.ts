import {
  accountNotLinkedRefusal,
  changedProvisioning,
  decideSsoLink,
  decideSsoSignIn,
  emailDomainOf,
  endedIntent,
  externalIdOf,
  type PuniReturnFacts,
  type PuniSsoFacts,
  type PuniSsoResolution,
} from '@puni-monorepo/user-platform-domain';
import type {
  PuniDomainClaimRepository,
  PuniLinkedIdentity,
  PuniLinkedIdentityRepository,
  PuniLinkIntent,
  PuniMembershipRepository,
  PuniPersonRepository,
  PuniScimLinkRepository,
  PuniSsoConnectionRepository,
} from '@puni-monorepo/user-platform-ports';
import { PuniSsoConnectionMissing } from './failures';
import { hasIdentityOf, lockIntentFacts, type PuniIntentReadingPorts } from './link-intents';
import { cleanNeverVerified, type PuniLinkingGuardPorts } from './linking-guard';

export interface PuniSsoResolverPorts extends PuniIntentReadingPorts, PuniLinkingGuardPorts {
  readonly ssoConnections: Pick<PuniSsoConnectionRepository, 'byId' | 'idsOfOrganization'>;
  readonly domainClaims: Pick<PuniDomainClaimRepository, 'verifiedClaimOf'>;
  readonly linkedIdentities: Pick<PuniLinkedIdentityRepository, 'personOf'>;
  readonly people: Pick<PuniPersonRepository, 'byEmail' | 'byId'>;
  readonly memberships: Pick<PuniMembershipRepository, 'byKey' | 'ofPerson'>;
  readonly scimLinks: PuniScimLinkRepository;
  /** Under organization:<organization>, which the resolver took before the person. */
  readonly applyJoinPolicy: (join: {
    readonly person: string;
    readonly organization: string;
  }) => Promise<unknown>;
}

export interface PuniSsoSignIn
  extends PuniLinkedIdentity, PuniReturnFacts, Pick<PuniSsoFacts, 'isEmailDenied'> {
  /** As the identity provider reports it. */
  readonly email: string;
  /** What the provider signed of the person: the claims of an ID token, or a SAML response's attributes. */
  readonly signedClaims: Readonly<Record<string, unknown>>;
  /** The link intent that started this round trip, from where only auth could write it. */
  readonly intent?: string | undefined;
}

/**
 * Whether a link by `intent` joins its person by the join policy, as a new account at the domain
 * would: one without a session, of a person who is no member and has no identity of the connection,
 * so that a removal of somebody who linked holds.
 */
async function isJoiningByLink(
  ports: PuniSsoResolverPorts,
  { person, session, connection }: PuniLinkIntent,
  organization: string,
): Promise<boolean> {
  if (session !== undefined) return false;
  if ((await ports.memberships.byKey({ organization, person })) !== undefined) return false;
  return !(await hasIdentityOf(ports, { person, connection }));
}

async function resolveLink(
  ports: PuniSsoResolverPorts,
  {
    connection,
    id,
    address,
  }: { readonly connection: string; readonly id: string; readonly address: string },
  facts: PuniSsoFacts,
): Promise<PuniSsoResolution> {
  const { locks, linkIntents } = ports;
  const { organization } = facts;
  const intent = await linkIntents.byId(id);
  // Read before the locks it needs, which come before the person's, and again under them.
  const isJoining = intent !== undefined && (await isJoiningByLink(ports, intent, organization));
  if (isJoining) {
    if (facts.provisionedPerson !== undefined) await locks.lock(`email:${address}`);
    await locks.lock(`organization:${organization}`);
  }
  const decision = decideSsoLink(
    facts,
    intent && (await lockIntentFacts(ports, intent, organization)),
  );
  if (decision.outcome === 'refused') return decision;
  const spending = await linkIntents.spend({ id, connection, now: ports.clock.now() });
  if (spending !== 'spent') return endedIntent;
  if (isJoining && (await isJoiningByLink(ports, intent, organization))) {
    await ports.applyJoinPolicy({ person: decision.person, organization });
  }
  return decision;
}

/**
 * Cleans the account whose address nobody proved, marks it verified and joins it by the join policy,
 * as for an account the sign-in makes; the organization is held with the person's own.
 */
async function takeOverAccount(
  ports: PuniSsoResolverPorts,
  { person, organization }: { readonly person: string; readonly organization: string },
): Promise<PuniSsoResolution> {
  const cleanup = await cleanNeverVerified(ports, {
    person,
    keeps: 'nothing',
    marksVerified: true,
    alsoLocks: { organizations: [organization] },
  });
  // Its address was proven meanwhile, so it is an account like any other.
  if (cleanup.outcome !== 'cleaned') return accountNotLinkedRefusal();
  await ports.applyJoinPolicy({ person, organization });
  return { outcome: 'link', person, signInNumber: cleanup.signInNumber };
}

type PuniSigningConnection = NonNullable<
  Awaited<ReturnType<PuniSsoResolverPorts['ssoConnections']['byId']>>
>;

async function acquireScimLink(
  { scimLinks }: PuniSsoResolverPorts,
  { externalIdClaim, scimConnection }: PuniSigningConnection,
  signedClaims: PuniSsoSignIn['signedClaims'],
): ReturnType<PuniScimLinkRepository['acquire']> {
  if (externalIdClaim === undefined || scimConnection === undefined) return { outcome: 'missing' };
  const externalId = externalIdOf(signedClaims, externalIdClaim);
  return externalId === undefined
    ? { outcome: 'missing' }
    : scimLinks.acquire({ scimConnection, externalId });
}

async function addressOwnerOf(
  { people }: PuniSsoResolverPorts,
  address: string,
): Promise<Pick<PuniSsoFacts, 'addressOwner' | 'addressOwnerProof'>> {
  const owner = await people.byEmail(address);
  if (owner === undefined) return { addressOwner: undefined };
  return {
    addressOwner: owner.id,
    addressOwnerProof: owner.emailVerified ? 'verified' : 'never-verified',
  };
}

/**
 * Whom a sign-in through an organization's identity provider signs in. It runs in the transaction
 * that writes the account and the session, after the connection's row is locked, so a refusal leaves
 * no trace and a connection cannot lose its domain meanwhile. The lock on the reported address makes
 * two first sign-ins of one address, through whichever connections, see each other's account.
 *
 * The SCIM link comes before that lock, since a SCIM request writes the rows of the link before it
 * writes the account, which takes the same lock: the other order could deadlock. A link names the
 * person, so where there is one the address decides nothing and is not locked.
 *
 * A link intent links only for the person who made it, in a browser still signed in as they were,
 * through the round trip it went out with, and only once: what it rests on is read under the locks
 * of its person and session, every refusal leaves it open, and of two sign-ins that carry it only
 * the one that removed it links.
 *
 * The answer never carries the reported address to an existing account: a linked person keeps
 * theirs. An account that nobody proved the address of counts as absent: it is cleaned of every way
 * in, after the lock on the address, and taken over. Only an account it makes or takes over, and a
 * link without a session of a person with no identity of the connection, join by the join policy,
 * so a removed person stays out at their next sign-in by a linked identity.
 */
export async function resolveSsoUser(
  ports: PuniSsoResolverPorts,
  { connection, subject, email, signedClaims, intent, isEmailDenied, ...returned }: PuniSsoSignIn,
): Promise<PuniSsoResolution> {
  const { domainClaims, linkedIdentities, locks, ssoConnections } = ports;
  const address = email.toLowerCase();
  const found = await ssoConnections.byId(connection);
  if (found === undefined) throw new PuniSsoConnectionMissing({ details: { connection } });
  const linkedPerson = await linkedIdentities.personOf({ connection, subject });
  const scimLink =
    linkedPerson === undefined
      ? await acquireScimLink(ports, found, signedClaims)
      : ({ outcome: 'missing' } as const);
  if (scimLink.outcome === 'changed') return changedProvisioning;
  const provisionedPerson = scimLink.outcome === 'acquired' ? scimLink.person : undefined;
  if (provisionedPerson === undefined) await locks.lock(`email:${address}`);
  const domain = emailDomainOf(address);
  const claim = domain === undefined ? undefined : await domainClaims.verifiedClaimOf(domain);
  const facts: PuniSsoFacts = {
    organization: found.organization,
    domainHolder: claim?.organization,
    isEmailDenied,
    linkedPerson,
    provisionedPerson,
    ...(await addressOwnerOf(ports, address)),
    ...returned,
  };
  if (intent !== undefined) return resolveLink(ports, { connection, id: intent, address }, facts);
  const decision = decideSsoSignIn(facts);
  const { organization } = found;
  if (decision.outcome === 'take-over') {
    return takeOverAccount(ports, { person: decision.person, organization });
  }
  // The account's join by the policy reads it under this lock, taken before the account is written.
  if (decision.outcome === 'create') await locks.lock(`organization:${organization}`);
  return decision;
}
