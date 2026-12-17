import { causeList } from '@puni-monorepo/shared-failures';
import type {
  PuniNamedErrorBody,
  PuniReauthenticationRequiredBody,
  PuniReauthenticationWay,
} from '@puni-monorepo/user-platform-contracts';
import {
  endedIntent,
  isIntentOfReturn,
  isJustReauthenticated,
  type PuniIntentFacts,
  type PuniReturnFacts,
} from '@puni-monorepo/user-platform-domain';
import type {
  PuniClock,
  PuniLinkedMethodRepository,
  PuniLinkIntent,
  PuniLinkIntentRepository,
  PuniLockPort,
  PuniMembershipRepository,
  PuniPersonRepository,
  PuniSession,
  PuniSessionRepository,
  PuniSignInCounter,
  PuniTransactionRunner,
} from '@puni-monorepo/user-platform-ports';
import { endedSignInRefusal, type PuniRequestOfPerson } from './ended-sign-ins';
import { enforcingClaimOf, type PuniEnforcementScopePorts } from './enforcement-scope';
import { accountChangeRefusal, type PuniAccountChangePorts, sessionEnded } from './session-stamp';

const intentLifetimeMs = 10 * 60_000;

export interface PuniIntentReadingPorts extends PuniEnforcementScopePorts {
  readonly clock: PuniClock;
  readonly locks: PuniLockPort;
  readonly people: Pick<PuniPersonRepository, 'byId'>;
  readonly memberships: Pick<PuniMembershipRepository, 'byKey'>;
  readonly sessions: PuniSessionRepository;
  readonly linkIntents: PuniLinkIntentRepository;
  readonly linkedMethods: Pick<PuniLinkedMethodRepository, 'ofPerson'>;
}

export interface PuniLinkStartPorts extends PuniIntentReadingPorts, PuniAccountChangePorts {
  readonly transactionRunner: PuniTransactionRunner;
  readonly signInCounter: Pick<PuniSignInCounter, 'endedOf'>;
}

interface PuniLinkStart extends PuniRequestOfPerson {
  /** Of the new intent, new and random. */
  readonly id: string;
  /** None where the request has itself just proven the account: the link-only sign-in. */
  readonly session: string | undefined;
  readonly connection: string;
}

const connectionNotFound: PuniNamedErrorBody = {
  error: 'sso-connection-not-found',
  error_description: 'no organization you are a member of has this SSO connection',
};

const identityLinkedAlready: PuniNamedErrorBody = {
  error: 'sso-identity-linked-already',
  error_description:
    'your account has an identity of this connection already: sign in through the identity provider',
};

/**
 * Whether the person's own address is at a domain `organization` holds verified while it enforces
 * SSO, which has closed every other way in to them: it stands in for a membership where an intent
 * has no session.
 */
async function isAtEnforcingDomain(
  ports: Pick<PuniIntentReadingPorts, 'people' | 'domainClaims' | 'rollouts'>,
  { person, organization }: { readonly person: string; readonly organization: string },
): Promise<boolean> {
  const email = (await ports.people.byId(person))?.email;
  const claim = email === undefined ? undefined : await enforcingClaimOf(ports, email);
  return claim?.organization === organization;
}

export async function hasIdentityOf(
  { linkedMethods }: Pick<PuniIntentReadingPorts, 'linkedMethods'>,
  { person, connection }: { readonly person: string; readonly connection: string },
): Promise<boolean> {
  return (await linkedMethods.ofPerson(person)).some(({ provider }) => provider === connection);
}

/** `session` where it is the person's and lives, which its lock keeps true until the transaction ends. */
async function lockLiveSession(
  { clock, locks, sessions }: Pick<PuniIntentReadingPorts, 'clock' | 'locks' | 'sessions'>,
  { person, session }: { readonly person: string; readonly session: string },
): Promise<PuniSession | undefined> {
  await locks.lock(`session:${session}`);
  const found = await sessions.byId(session);
  return found?.person === person && found.expiresAt > clock.now() ? found : undefined;
}

/** A password proves the person again only where it still lets them in at all. */
export async function reauthenticationWaysOf(
  ports: Pick<PuniIntentReadingPorts, 'people' | 'domainClaims' | 'rollouts' | 'linkedMethods'>,
  person: string,
): Promise<readonly PuniReauthenticationWay[]> {
  const email = (await ports.people.byId(person))?.email;
  const isEnforced = email !== undefined && (await enforcingClaimOf(ports, email)) !== undefined;
  const methods = await ports.linkedMethods.ofPerson(person);
  const hasPassword = methods.some(({ provider }) => provider === 'credential');
  return hasPassword && !isEnforced ? ['password', 'sign-in'] : ['sign-in'];
}

export function reauthenticationRequired(
  ways: readonly PuniReauthenticationWay[],
  reason = 'this needs a proof that it is still you from the last 10 minutes',
): PuniReauthenticationRequiredBody {
  const how = ways.includes('password') ? 'enter your password, or sign in again' : 'sign in again';
  return { error: 'reauthentication-required', error_description: `${reason}: ${how}`, ways };
}

/**
 * Writes the wish of a person to link the identity they next sign in with through `connection`. A
 * link is a way in, so it is an account change: a session that an identity provider made is refused
 * before anything else, unless the provider's organization holds the verified domain of the person's
 * address, and an intent is written only where the person's sign-ins did not end after the request
 * began. A session must have re-authenticated in the last 10 minutes, read under its lock. One
 * without a session is made only by a request that has just proven the account, for a person with no
 * identity of the connection yet. A connection of an organization the person may not link to is
 * answered as one that does not exist.
 */
export function createLinkIntent(
  ports: PuniLinkStartPorts,
  { id, person, session, connection, signInNumber }: PuniLinkStart,
): Promise<PuniNamedErrorBody | undefined> {
  const { clock, linkIntents, locks, memberships, ssoConnections, transactionRunner } = ports;
  return transactionRunner.run(async () => {
    const refusal = session === undefined ? undefined : await accountChangeRefusal(ports, session);
    if (refusal !== undefined) return refusal;
    const found = await ssoConnections.byId(connection);
    if (found === undefined) return connectionNotFound;
    const { organization } = found;
    await locks.lock(`organization:${organization}`);
    const isMember = (await memberships.byKey({ organization, person })) !== undefined;
    const isAdmitted =
      isMember ||
      (session === undefined && (await isAtEnforcingDomain(ports, { person, organization })));
    if (!isAdmitted) return connectionNotFound;
    const ended = await endedSignInRefusal(ports, { person, signInNumber });
    if (ended !== undefined) return ended;
    if (session === undefined) {
      if (await hasIdentityOf(ports, { person, connection })) return identityLinkedAlready;
    } else {
      const live = await lockLiveSession(ports, { person, session });
      if (live === undefined) return sessionEnded;
      if (!isJustReauthenticated(live.reauthenticatedAt, clock.now())) {
        return reauthenticationRequired(await reauthenticationWaysOf(ports, person));
      }
    }
    const createdAt = clock.now();
    const expiresAt = new Date(createdAt.getTime() + intentLifetimeMs);
    await linkIntents.add({ id, person, session, connection, createdAt, expiresAt });
    return undefined;
  });
}

interface PuniStartedSignIn<Started> {
  readonly started: Started;
  /** The AuthnRequest the browser leaves with, where the connection speaks SAML. */
  readonly authnRequest: string | undefined;
}

/**
 * Makes a link intent and has `startSignIn` begin the sign-in that carries it, whose AuthnRequest is
 * recorded with it; where the start rejects, the intent ends.
 */
export async function startLink<Started>(
  ports: PuniLinkStartPorts,
  asked: PuniLinkStart,
  startSignIn: (intent: string) => Promise<PuniStartedSignIn<Started>>,
): Promise<{ readonly started: Started } | { readonly refusal: PuniNamedErrorBody }> {
  const { id } = asked;
  const refusal = await createLinkIntent(ports, asked);
  if (refusal !== undefined) return { refusal };
  try {
    const { started, authnRequest } = await startSignIn(id);
    if (authnRequest === undefined) return { started };
    const recording = await ports.linkIntents.recordAuthnRequest({ id, authnRequest });
    return recording === 'recorded' ? { started } : { refusal: sessionEnded };
  } catch (cause) {
    const [removal] = await Promise.allSettled([ports.linkIntents.remove(id)]);
    throw removal.status === 'rejected' ? causeList([cause, removal.reason]) : cause;
  }
}

export interface PuniLinkReturn extends PuniReturnFacts {
  readonly intent: string;
}

/**
 * Why the browser that came back cannot link by the intent, told before its AuthnRequest is spent.
 * It holds no lock, so `resolveSsoUser` judges the same again where it links.
 */
export async function linkReturnRefusal(
  { linkIntents }: Pick<PuniIntentReadingPorts, 'linkIntents'>,
  { intent: id, ...returned }: PuniLinkReturn,
): Promise<PuniNamedErrorBody | undefined> {
  const intent = await linkIntents.byId(id);
  if (intent !== undefined) {
    const { person, session, authnRequest } = intent;
    // A browser's session lives, so one that is the intent's does too.
    const facts = {
      person,
      authnRequest,
      session: session === undefined ? undefined : { id: session, isLive: true },
    };
    if (isIntentOfReturn(facts, returned)) return undefined;
  }
  return { error: endedIntent.error, error_description: endedIntent.reason };
}

/**
 * What `intent` rests on, under the locks of its person and then its session. Without a session, an
 * address at a domain the organization holds while it enforces SSO stands in for a membership.
 */
export async function lockIntentFacts(
  ports: PuniIntentReadingPorts,
  { person, session, authnRequest }: PuniLinkIntent,
  organization: string,
): Promise<PuniIntentFacts> {
  await ports.locks.lock(`person:${person}`);
  const isLive =
    session !== undefined && (await lockLiveSession(ports, { person, session })) !== undefined;
  // A removal at this moment ends as one just after the link, so no lock of the organization is taken.
  const membership = await ports.memberships.byKey({ organization, person });
  const isMember =
    membership !== undefined ||
    (session === undefined && (await isAtEnforcingDomain(ports, { person, organization })));
  return {
    person,
    authnRequest,
    isMember,
    session: session === undefined ? undefined : { id: session, isLive },
  };
}
