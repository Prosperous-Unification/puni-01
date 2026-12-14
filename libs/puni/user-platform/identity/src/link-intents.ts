import { causeList } from '@puni-monorepo/shared-failures';
import type { PuniNamedErrorBody } from '@puni-monorepo/user-platform-contracts';
import {
  endedIntent,
  isIntentOfReturn,
  type PuniIntentFacts,
  type PuniReturnFacts,
} from '@puni-monorepo/user-platform-domain';
import type {
  PuniClock,
  PuniLinkIntent,
  PuniLinkIntentRepository,
  PuniLockPort,
  PuniMembershipRepository,
  PuniSessionRepository,
  PuniTransactionRunner,
} from '@puni-monorepo/user-platform-ports';
import { accountChangeRefusal, type PuniAccountChangePorts, sessionEnded } from './session-stamp';

const intentLifetimeMs = 10 * 60_000;

export interface PuniIntentReadingPorts {
  readonly clock: PuniClock;
  readonly locks: PuniLockPort;
  readonly memberships: Pick<PuniMembershipRepository, 'byKey'>;
  readonly sessions: PuniSessionRepository;
  readonly linkIntents: PuniLinkIntentRepository;
}

export interface PuniLinkStartPorts extends PuniIntentReadingPorts, PuniAccountChangePorts {
  readonly transactionRunner: PuniTransactionRunner;
}

interface PuniLinkStart {
  /** Of the new intent, new and random. */
  readonly id: string;
  readonly person: string;
  readonly session: string;
  readonly connection: string;
}

/** Whether `session` is the person's and lives, which its lock keeps true until the transaction ends. */
async function lockLiveSession(
  { clock, locks, sessions }: PuniIntentReadingPorts,
  { person, session }: { readonly person: string; readonly session: string },
): Promise<boolean> {
  await locks.lock(`session:${session}`);
  const found = await sessions.byId(session);
  return found?.person === person && found.expiresAt > clock.now();
}

/**
 * Writes the wish of a session's person to link the identity they next sign in with through
 * `connection`. A link is a way in, so it is an account change, and a session that an identity
 * provider made is refused before anything else, unless the provider's organization holds the
 * verified domain of the person's address. A connection of an organization they are no member of is
 * answered as one that does not exist.
 */
export function createLinkIntent(
  ports: PuniLinkStartPorts,
  { id, person, session, connection }: PuniLinkStart,
): Promise<PuniNamedErrorBody | undefined> {
  const { clock, linkIntents, locks, memberships, ssoConnections, transactionRunner } = ports;
  return transactionRunner.run(async () => {
    const refusal = await accountChangeRefusal(ports, session);
    if (refusal !== undefined) return refusal;
    const found = await ssoConnections.byId(connection);
    if (found !== undefined) await locks.lock(`organization:${found.organization}`);
    const membership =
      found && (await memberships.byKey({ organization: found.organization, person }));
    if (membership === undefined) {
      return {
        error: 'sso-connection-not-found',
        error_description: 'no organization you are a member of has this SSO connection',
      };
    }
    await locks.lock(`person:${person}`);
    if (!(await lockLiveSession(ports, { person, session }))) return sessionEnded;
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

/** What `intent` rests on, under the locks of its person and then its session. */
export async function lockIntentFacts(
  ports: PuniIntentReadingPorts,
  { person, session, authnRequest }: PuniLinkIntent,
  organization: string,
): Promise<PuniIntentFacts> {
  await ports.locks.lock(`person:${person}`);
  const isLive = session !== undefined && (await lockLiveSession(ports, { person, session }));
  // A removal at this moment ends as one just after the link, so no lock of the organization is taken.
  const membership = await ports.memberships.byKey({ organization, person });
  return {
    person,
    authnRequest,
    isMember: membership !== undefined,
    session: session === undefined ? undefined : { id: session, isLive },
  };
}
