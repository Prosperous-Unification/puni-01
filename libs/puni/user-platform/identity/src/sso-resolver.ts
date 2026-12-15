import {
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
  PuniPersonRepository,
  PuniScimLinkRepository,
  PuniSsoConnectionRepository,
} from '@puni-monorepo/user-platform-ports';
import { PuniSsoConnectionMissing } from './failures';
import { lockIntentFacts, type PuniIntentReadingPorts } from './link-intents';

export interface PuniSsoResolverPorts extends PuniIntentReadingPorts {
  readonly ssoConnections: Pick<PuniSsoConnectionRepository, 'byId'>;
  readonly domainClaims: Pick<PuniDomainClaimRepository, 'verifiedClaimOf'>;
  readonly linkedIdentities: Pick<PuniLinkedIdentityRepository, 'personOf'>;
  readonly people: Pick<PuniPersonRepository, 'byEmail'>;
  readonly scimLinks: PuniScimLinkRepository;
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

async function resolveLink(
  ports: PuniSsoResolverPorts,
  { connection, id }: { readonly connection: string; readonly id: string },
  facts: PuniSsoFacts,
): Promise<PuniSsoResolution> {
  const intent = await ports.linkIntents.byId(id);
  const decision = decideSsoLink(
    facts,
    intent && (await lockIntentFacts(ports, intent, facts.organization)),
  );
  if (decision.outcome === 'refused') return decision;
  const spending = await ports.linkIntents.spend({ id, connection, now: ports.clock.now() });
  return spending === 'spent' ? decision : endedIntent;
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
 * theirs. Only an account it makes joins by the join policy, so a removed person stays out at their
 * next sign-in by a linked identity.
 */
export async function resolveSsoUser(
  ports: PuniSsoResolverPorts,
  { connection, subject, email, signedClaims, intent, isEmailDenied, ...returned }: PuniSsoSignIn,
): Promise<PuniSsoResolution> {
  const { domainClaims, linkedIdentities, locks, people, ssoConnections } = ports;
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
    addressOwner: (await people.byEmail(address))?.id,
    ...returned,
  };
  if (intent !== undefined) return resolveLink(ports, { connection, id: intent }, facts);
  const decision = decideSsoSignIn(facts);
  // The account's join by the policy reads it under this lock, taken before the account is written.
  if (decision.outcome === 'create') await locks.lock(`organization:${found.organization}`);
  return decision;
}
