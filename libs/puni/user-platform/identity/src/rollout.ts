import type {
  PuniLinkPromptBody,
  PuniMemberLinkBody,
  PuniNamedErrorBody,
  PuniRolloutBody,
} from '@puni-monorepo/user-platform-contracts';
import {
  isLinkPromptDue,
  mayManageSso,
  type PuniRateAnswer,
  type PuniRolloutMoveRefusalReason,
  type PuniRolloutState,
  rolloutMoveRefusalReason,
} from '@puni-monorepo/user-platform-domain';
import type {
  PuniClock,
  PuniFeedEvents,
  PuniLinkedMethodRepository,
  PuniLinkPromptRepository,
  PuniLockPort,
  PuniMembershipRepository,
  PuniOrganizationRepository,
  PuniPersonRepository,
  PuniRollout,
  PuniRolloutSettingRepository,
  PuniSessionRepository,
  PuniSessionStampRepository,
  PuniSsoConnectionRepository,
  PuniTransactionRunner,
} from '@puni-monorepo/user-platform-ports';
import { enforcingClaimOf, type PuniEnforcementScopePorts } from './enforcement-scope';
import {
  type PuniLinkStartPorts,
  reauthenticationRequired,
  reauthenticationWaysOf,
  startLink,
} from './link-intents';
import { queueLinkedState } from './linking-guard';
import { accountChangeRefusal, type PuniAccountChangePorts, sessionEnded } from './session-stamp';

export interface PuniRolloutPorts {
  readonly transactionRunner: PuniTransactionRunner;
  readonly locks: PuniLockPort;
  readonly clock: PuniClock;
  readonly people: Pick<PuniPersonRepository, 'byId'>;
  readonly memberships: Pick<PuniMembershipRepository, 'byKey' | 'ofOrganization' | 'ofPerson'>;
  readonly sessions: PuniSessionRepository;
  readonly ssoConnections: Pick<PuniSsoConnectionRepository, 'byId' | 'idsOfOrganization'>;
  readonly linkedMethods: Pick<PuniLinkedMethodRepository, 'ofPerson'>;
  readonly rolloutSettings: PuniRolloutSettingRepository;
  readonly linkPrompts: PuniLinkPromptRepository;
  readonly organizations: Pick<PuniOrganizationRepository, 'addActivity'>;
  readonly feedEvents: PuniFeedEvents;
}

interface PuniRolloutActor {
  readonly organization: string;
  readonly person: string;
  readonly session: string;
}

type PuniRefused = { readonly refusal: PuniNamedErrorBody };

type PuniRefusalName =
  | PuniRolloutMoveRefusalReason
  | 'not-permitted'
  | 'not-a-member'
  | 'sso-sign-in-required'
  | 'rollout-not-available'
  | 'grace-date-past'
  | 'link-prompt-not-found';

const refusals: Readonly<Record<PuniRefusalName, string>> = {
  'not-permitted': 'only an owner or admin of the organization manages its SSO rollout',
  'not-a-member': 'you are no member of this organization',
  'rollout-step-skipped':
    'SSO goes from off to available first, so that members link their identities before it is enforced',
  'enforcement-not-served':
    'enforcement is turned on and off with its own preconditions, not by this change',
  'sso-sign-in-required':
    "make SSO available from a session you signed in to through one of the organization's connections, with your own linked identity",
  'rollout-not-available': 'the organization has not made SSO available',
  'grace-date-past': 'the grace date is past: choose one still to come',
  'link-prompt-not-found': 'the organization asks nobody to link an identity now',
};

const refuse = (name: PuniRefusalName): PuniRefused => ({
  refusal: { error: name, error_description: refusals[name] },
});

function bodyOf(organization: string, rollout: PuniRollout | undefined): PuniRolloutBody {
  return {
    organization,
    state: rollout?.state ?? 'off',
    ...(rollout?.graceDate && { graceDate: rollout.graceDate.toISOString() }),
  };
}

async function isManager(
  { memberships }: Pick<PuniRolloutPorts, 'memberships'>,
  { organization, person }: Pick<PuniRolloutActor, 'organization' | 'person'>,
): Promise<boolean> {
  return mayManageSso((await memberships.byKey({ organization, person }))?.role);
}

/** The SSO sign-in of the admin's own session, where one of the organization's connections made it. */
async function openingSignInOf(
  { sessions, ssoConnections }: Pick<PuniRolloutPorts, 'sessions' | 'ssoConnections'>,
  { organization, person, session }: PuniRolloutActor,
) {
  const found = await sessions.byId(session);
  if (found?.person !== person || found.ssoConnection === undefined) return undefined;
  const connection = await ssoConnections.byId(found.ssoConnection);
  if (connection?.organization !== organization) return undefined;
  return {
    openingAdmin: person,
    openingConnection: connection.id,
    openingSignInAt: found.reauthenticatedAt,
  };
}

/**
 * Moves the organization's rollout to `state`, judged under organization:<id> so that two changes at
 * once are judged one after the other. Off becomes available only from the admin's own session made
 * through one of the organization's connections, which is recorded; available becomes off and forgets
 * the grace date and every postponement. Nothing else moves it, and each move is a row of the log.
 */
export function moveRollout(
  ports: PuniRolloutPorts,
  { state, ...actor }: PuniRolloutActor & { readonly state: PuniRolloutState },
): Promise<{ readonly rollout: PuniRolloutBody } | PuniRefused> {
  const { organization, person, session } = actor;
  return ports.transactionRunner.run(async () => {
    await ports.locks.lock(`organization:${organization}`);
    if (!(await isManager(ports, actor))) return refuse('not-permitted');
    const stored = await ports.rolloutSettings.byOrganization(organization);
    const from = stored?.state ?? 'off';
    if (from === state) return { rollout: bodyOf(organization, stored) };
    const reason = rolloutMoveRefusalReason(from, state);
    if (reason !== undefined) return refuse(reason);
    let moved: PuniRollout = { organization, state };
    if (state === 'available') {
      const opening = await openingSignInOf(ports, actor);
      if (opening === undefined) return refuse('sso-sign-in-required');
      moved = { ...moved, ...opening };
    } else {
      await ports.linkPrompts.removeOfOrganization(organization);
    }
    await ports.rolloutSettings.save(moved);
    await ports.organizations.addActivity({
      organization,
      actor: { kind: 'person', id: person },
      session,
      action: 'rollout.moved',
      target: `organization:${organization}`,
      summary: `moved the SSO rollout from ${from} to ${state}`,
      at: ports.clock.now(),
    });
    return { rollout: bodyOf(organization, moved) };
  });
}

/** Sets the date the reminders run up to while SSO is available, or clears it where `undefined`. */
export function setGraceDate(
  ports: PuniRolloutPorts,
  { graceDate, ...actor }: PuniRolloutActor & { readonly graceDate: Date | undefined },
): Promise<{ readonly rollout: PuniRolloutBody } | PuniRefused> {
  const { organization, person, session } = actor;
  return ports.transactionRunner.run(async () => {
    await ports.locks.lock(`organization:${organization}`);
    if (!(await isManager(ports, actor))) return refuse('not-permitted');
    const stored = await ports.rolloutSettings.byOrganization(organization);
    if (stored?.state !== 'available') return refuse('rollout-not-available');
    const now = ports.clock.now();
    if (graceDate !== undefined && graceDate <= now) return refuse('grace-date-past');
    const changed = { ...stored, graceDate };
    await ports.rolloutSettings.save(changed);
    await ports.organizations.addActivity({
      organization,
      actor: { kind: 'person', id: person },
      session,
      action: 'rollout.grace-date-set',
      target: `organization:${organization}`,
      summary: graceDate
        ? `set the grace date of the SSO rollout to ${graceDate.toISOString()}`
        : 'cleared the grace date of the SSO rollout',
      at: now,
    });
    return { rollout: bodyOf(organization, changed) };
  });
}

async function isLinkedIn(
  ports: Pick<PuniRolloutPorts, 'linkedMethods'>,
  person: string,
  connections: readonly string[],
): Promise<boolean> {
  const methods = await ports.linkedMethods.ofPerson(person);
  return methods.some(({ provider }) => connections.includes(provider));
}

/** The rollout and, for its owners and admins alone, whether each member has linked an identity. */
export function rolloutOverviewOf(
  ports: PuniRolloutPorts,
  actor: Pick<PuniRolloutActor, 'organization' | 'person'>,
): Promise<{ readonly rollout: PuniRolloutBody } | PuniRefused> {
  const { organization } = actor;
  return ports.transactionRunner.run(async () => {
    if (!(await isManager(ports, actor))) return refuse('not-permitted');
    const stored = await ports.rolloutSettings.byOrganization(organization);
    const connections = await ports.ssoConnections.idsOfOrganization(organization);
    const members: PuniMemberLinkBody[] = [];
    for (const { person, role } of await ports.memberships.ofOrganization(organization)) {
      members.push({
        person,
        email: (await ports.people.byId(person))?.email ?? '',
        role,
        isLinked: await isLinkedIn(ports, person, connections),
        isPostponed: (await ports.linkPrompts.byKey({ organization, person })) !== undefined,
      });
    }
    return { rollout: { ...bodyOf(organization, stored), members } };
  });
}

/** The connection a prompt links through: the one the admin opened SSO by, while it is there. */
async function promptConnectionOf(
  { ssoConnections }: Pick<PuniRolloutPorts, 'ssoConnections'>,
  { organization, openingConnection }: PuniRollout,
): Promise<string | undefined> {
  if (openingConnection !== undefined) {
    const opening = await ssoConnections.byId(openingConnection);
    if (opening?.organization === organization) return opening.id;
  }
  return (await ssoConnections.idsOfOrganization(organization))[0];
}

/** Each organization of the person that asks them now to link an identity of its connection. */
export async function linkPromptsOf(
  ports: PuniRolloutPorts,
  { person }: { readonly person: string },
): Promise<readonly PuniLinkPromptBody[]> {
  const prompts: PuniLinkPromptBody[] = [];
  for (const { organization } of await ports.memberships.ofPerson(person)) {
    const rollout = await ports.rolloutSettings.byOrganization(organization);
    if (rollout === undefined) continue;
    const connection = await promptConnectionOf(ports, rollout);
    if (connection === undefined) continue;
    const connections = await ports.ssoConnections.idsOfOrganization(organization);
    const isDue = isLinkPromptDue({
      state: rollout.state,
      isLinked: await isLinkedIn(ports, person, connections),
      graceDate: rollout.graceDate,
      postponedAt: (await ports.linkPrompts.byKey({ organization, person }))?.postponedAt,
      now: ports.clock.now(),
    });
    const { graceDate } = rollout;
    if (isDue)
      prompts.push({
        organization,
        connection,
        ...(graceDate && { graceDate: graceDate.toISOString() }),
      });
  }
  return prompts;
}

/**
 * Asks the member no more until the grace date, under organization:<id> as a move of the rollout,
 * and tells the organization of the member's linked state, which shows the postponement.
 */
export function postponeLinkPrompt(
  ports: PuniRolloutPorts,
  { organization, person }: Pick<PuniRolloutActor, 'organization' | 'person'>,
): Promise<{ readonly postponedAt: Date } | PuniRefused> {
  return ports.transactionRunner.run(async () => {
    await ports.locks.lock(`organization:${organization}`);
    if ((await ports.memberships.byKey({ organization, person })) === undefined) {
      return refuse('not-a-member');
    }
    const rollout = await ports.rolloutSettings.byOrganization(organization);
    if (rollout?.state !== 'available') return refuse('rollout-not-available');
    const postponedAt = ports.clock.now();
    if (rollout.graceDate !== undefined && postponedAt >= rollout.graceDate) {
      return refuse('grace-date-past');
    }
    await ports.linkPrompts.postpone({ organization, person, postponedAt });
    await queueLinkedState(ports, { organization, person });
    return { postponedAt };
  });
}

/**
 * Starts the link a prompt asks for, through the organization's prompt connection. It is an account
 * change as every start of a link is, so a session another organization's identity provider made is
 * refused first, and then as `startLink` refuses it.
 */
export async function startPromptedLink<Started>(
  ports: PuniRolloutPorts & PuniLinkStartPorts,
  asked: Omit<Parameters<typeof startLink>[1], 'connection'> & { readonly organization: string },
  startSignIn: (
    intent: string,
    connection: string,
  ) => ReturnType<Parameters<typeof startLink<Started>>[2]>,
): Promise<{ readonly started: Started } | PuniRefused> {
  const { organization, session, ...start } = asked;
  if (session === undefined) return { refusal: sessionEnded };
  const confined = await accountChangeRefusal(ports, session);
  if (confined !== undefined) return { refusal: confined };
  const rollout = await ports.rolloutSettings.byOrganization(organization);
  const connection = rollout?.state === 'available' && (await promptConnectionOf(ports, rollout));
  if (!connection) return refuse('link-prompt-not-found');
  return startLink(ports, { ...start, session, connection }, (intent) =>
    startSignIn(intent, connection),
  );
}

export interface PuniReauthenticationPorts
  extends PuniAccountChangePorts, PuniEnforcementScopePorts {
  readonly transactionRunner: PuniTransactionRunner;
  readonly locks: PuniLockPort;
  readonly clock: PuniClock;
  readonly sessions: PuniSessionRepository & PuniSessionStampRepository;
  readonly linkedMethods: Pick<PuniLinkedMethodRepository, 'ofPerson'>;
  /** On the counters of the sign-in by password, so that wrong passwords count with its own. */
  readonly limitPasswordSignIn: (asked: {
    readonly ip: string;
    readonly email: string;
  }) => Promise<PuniRateAnswer>;
}

const wrongPassword: PuniNamedErrorBody = {
  error: 'invalid-password',
  error_description: 'the password is wrong',
};

/**
 * Has the session count as just re-authenticated where `isPasswordRight` says the person's password
 * is. It is an account change, so a session another organization's identity provider made is refused
 * first; the password of a person at a domain whose organization enforces SSO proves nothing, and is
 * refused unchecked. The check stands under the limits of the sign-in by password.
 */
export async function reauthenticateByPassword(
  ports: PuniReauthenticationPorts,
  {
    person,
    session,
    ip,
  }: { readonly person: string; readonly session: string; readonly ip: string },
  isPasswordRight: () => Promise<boolean>,
): Promise<
  { readonly reauthenticatedAt: Date } | PuniRefused | { readonly retryAfterSeconds: number }
> {
  const confined = await accountChangeRefusal(ports, session);
  if (confined !== undefined) return { refusal: confined };
  const email = (await ports.people.byId(person))?.email;
  if (email === undefined) return { refusal: sessionEnded };
  const claim = await enforcingClaimOf(ports, email);
  if (claim !== undefined) {
    const reason = `the organization that holds ${claim.domain} lets people there in only through its identity provider, so a password proves nothing`;
    return { refusal: reauthenticationRequired(['sign-in'], reason) };
  }
  const limit = await ports.limitPasswordSignIn({ ip, email });
  if (limit.outcome === 'limited') return { retryAfterSeconds: limit.retryAfterSeconds };
  const ways = await reauthenticationWaysOf(ports, person);
  if (!ways.includes('password')) {
    return { refusal: reauthenticationRequired(ways, 'your account has no password') };
  }
  if (!(await isPasswordRight())) return { refusal: wrongPassword };
  return ports.transactionRunner.run(async () => {
    await ports.locks.lock(`session:${session}`);
    const found = await ports.sessions.byId(session);
    const at = ports.clock.now();
    if (found?.person !== person || found.expiresAt <= at) return { refusal: sessionEnded };
    const marked = await ports.sessions.markReauthenticated({ id: session, at });
    return marked === 'marked' ? { reauthenticatedAt: at } : { refusal: sessionEnded };
  });
}
