import {
  decideSsoLink,
  decideSsoSignIn,
  emailDomainOf,
  endedIntent,
  type PuniReturnFacts,
  type PuniSsoFacts,
  type PuniSsoResolution,
} from '@puni-monorepo/user-platform-domain';
import type {
  PuniDomainClaimRepository,
  PuniLinkedIdentity,
  PuniLinkedIdentityRepository,
  PuniPersonRepository,
  PuniSsoConnectionRepository,
} from '@puni-monorepo/user-platform-ports';
import { PuniSsoConnectionMissing } from './failures';
import { lockIntentFacts, type PuniIntentReadingPorts } from './link-intents';

export interface PuniSsoResolverPorts extends PuniIntentReadingPorts {
  readonly ssoConnections: Pick<PuniSsoConnectionRepository, 'byId'>;
  readonly domainClaims: Pick<PuniDomainClaimRepository, 'verifiedClaimOf'>;
  readonly linkedIdentities: PuniLinkedIdentityRepository;
  readonly people: Pick<PuniPersonRepository, 'byEmail'>;
}

export interface PuniSsoSignIn
  extends PuniLinkedIdentity, PuniReturnFacts, Pick<PuniSsoFacts, 'isEmailDenied'> {
  /** As the identity provider reports it. */
  readonly email: string;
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

/**
 * Whom a sign-in through an organization's identity provider signs in. It runs in the transaction
 * that writes the account and the session, after the connection's row is locked, so a refusal leaves
 * no trace and a connection cannot lose its domain meanwhile. The lock on the reported address makes
 * two first sign-ins of one address, through whichever connections, see each other's account.
 *
 * A link intent links only for the person who made it, in a browser still signed in as they were,
 * through the round trip it went out with, and only once: what it rests on is read under the locks
 * of its person and session, every refusal leaves it open, and of two sign-ins that carry it only
 * the one that removed it links.
 *
 * The answer never carries the reported address to an existing account: a linked person keeps
 * theirs.
 */
export async function resolveSsoUser(
  ports: PuniSsoResolverPorts,
  { connection, subject, email, intent, isEmailDenied, ...returned }: PuniSsoSignIn,
): Promise<PuniSsoResolution> {
  const { domainClaims, linkedIdentities, locks, people, ssoConnections } = ports;
  const address = email.toLowerCase();
  await locks.lock(`email:${address}`);
  const found = await ssoConnections.byId(connection);
  if (found === undefined) throw new PuniSsoConnectionMissing({ details: { connection } });
  const domain = emailDomainOf(address);
  const claim = domain === undefined ? undefined : await domainClaims.verifiedClaimOf(domain);
  const facts: PuniSsoFacts = {
    organization: found.organization,
    domainHolder: claim?.organization,
    isEmailDenied,
    linkedPerson: await linkedIdentities.personOf({ connection, subject }),
    addressOwner: (await people.byEmail(address))?.id,
    ...returned,
  };
  if (intent === undefined) return decideSsoSignIn(facts);
  return resolveLink(ports, { connection, id: intent }, facts);
}
