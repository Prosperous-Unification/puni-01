import { causeList } from '@puni-monorepo/shared-failures';
import type { PuniNamedErrorBody } from '@puni-monorepo/user-platform-contracts';
import type { PuniIntentFacts } from '@puni-monorepo/user-platform-domain';
import type {
  PuniClock,
  PuniLinkIntent,
  PuniLinkIntentRepository,
  PuniLockPort,
  PuniMembershipRepository,
  PuniSessionRepository,
  PuniSsoConnectionRepository,
  PuniTransactionRunner,
} from '@puni-monorepo/user-platform-ports';

const intentLifetimeMs = 10 * 60_000;

export interface PuniIntentReadingPorts {
  readonly clock: PuniClock;
  readonly locks: PuniLockPort;
  readonly memberships: Pick<PuniMembershipRepository, 'byKey'>;
  readonly sessions: PuniSessionRepository;
  readonly linkIntents: PuniLinkIntentRepository;
}

export interface PuniLinkStartPorts extends PuniIntentReadingPorts {
  readonly transactionRunner: PuniTransactionRunner;
  readonly ssoConnections: Pick<PuniSsoConnectionRepository, 'byId'>;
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

function addIntent(
  ports: PuniLinkStartPorts,
  { id, person, session, connection }: PuniLinkStart,
): Promise<PuniNamedErrorBody | undefined> {
  const { clock, linkIntents, locks, memberships, ssoConnections, transactionRunner } = ports;
  return transactionRunner.run(async () => {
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
    if (!(await lockLiveSession(ports, { person, session }))) {
      return { error: 'session-required', error_description: 'the session has ended' };
    }
    const createdAt = clock.now();
    const expiresAt = new Date(createdAt.getTime() + intentLifetimeMs);
    await linkIntents.add({ id, person, session, connection, createdAt, expiresAt });
    return undefined;
  });
}

/**
 * Lets the person of `session` link the identity they next sign in with through `connection`, and
 * has `startSignIn` begin that sign-in; where it rejects, the intent ends. A connection of an
 * organization they are no member of is answered as one that does not exist.
 */
export async function startLink<Started>(
  ports: PuniLinkStartPorts,
  asked: PuniLinkStart,
  startSignIn: (intent: string) => Promise<Started>,
): Promise<{ readonly started: Started } | { readonly refusal: PuniNamedErrorBody }> {
  const refusal = await addIntent(ports, asked);
  if (refusal !== undefined) return { refusal };
  try {
    return { started: await startSignIn(asked.id) };
  } catch (cause) {
    const [removal] = await Promise.allSettled([ports.linkIntents.remove(asked.id)]);
    throw removal.status === 'rejected' ? causeList([cause, removal.reason]) : cause;
  }
}

/** What `intent` rests on, under the locks of its person and then its session. */
export async function lockIntentFacts(
  ports: PuniIntentReadingPorts,
  { person, session }: PuniLinkIntent,
  organization: string,
): Promise<PuniIntentFacts> {
  await ports.locks.lock(`person:${person}`);
  const isLive = session !== undefined && (await lockLiveSession(ports, { person, session }));
  // A removal at this moment ends as one just after the link, so no lock of the organization is taken.
  const membership = await ports.memberships.byKey({ organization, person });
  return {
    person,
    isMember: membership !== undefined,
    session: session === undefined ? undefined : { id: session, isLive },
  };
}
