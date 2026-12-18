import {
  type PuniNamedErrorBody,
  selfGrantLapsed,
  sessionEnded,
  sessionLifetimeEnded,
} from '@puni-monorepo/user-platform-contracts';
import type {
  PuniGrant,
  PuniLastUse,
  PuniSelfGrantBounds,
} from '@puni-monorepo/user-platform-domain';
import type {
  PuniClock,
  PuniGrantRepository,
  PuniGrantUseRepository,
  PuniIds,
  PuniLockPort,
  PuniMembershipRepository,
  PuniOrganizationGrantRepository,
  PuniSelfGrantEndRepository,
  PuniSelfGrantHistoryRepository,
  PuniSignedInSession,
  PuniSignedInSessionRepository,
  PuniTransactionRunner,
} from '@puni-monorepo/user-platform-ports';
import { PuniGrantChanged } from './failures';

/** What every use of a self grant reads and writes: its session, its use, lapse and end, the policy. */
export interface PuniLiveSelfGrantPorts {
  readonly clock: PuniClock;
  readonly sessions: Pick<PuniSignedInSessionRepository, 'signedInSessionOf'>;
  readonly grants: Pick<PuniOrganizationGrantRepository, 'activeSelfGrantOf'> &
    Pick<PuniGrantUseRepository, 'useOf' | 'recordUse' | 'lapse'> &
    PuniSelfGrantEndRepository;
  readonly selfGrantBounds: PuniSelfGrantBoundsOf;
}

/** How the organization's session policy bounds a self grant of `session` at `now`. */
export type PuniSelfGrantBoundsOf = (asked: {
  readonly organization: string;
  readonly session: PuniSignedInSession;
  readonly lastUse: PuniLastUse | undefined;
  readonly now: Date;
}) => Promise<PuniSelfGrantBounds>;

/**
 * `grants.replace` renews the self grant of a session renewed since it was made, and
 * `grants.lastSelfGrantUseOf` judges the one it makes after another there.
 */
export interface PuniSelectionPorts extends PuniLiveSelfGrantPorts {
  readonly transactionRunner: PuniTransactionRunner;
  readonly locks: PuniLockPort;
  readonly ids: PuniIds;
  readonly memberships: Pick<PuniMembershipRepository, 'byKey'>;
  readonly grants: PuniLiveSelfGrantPorts['grants'] &
    Pick<PuniGrantRepository, 'add' | 'replace'> &
    PuniSelfGrantHistoryRepository;
  /** What a self grant stands for at; the audience of the tokens minted from it. */
  readonly selfGrantAudience: string;
  /** Why the session may take no self grant in the organization, its membership aside. */
  readonly selfGrantRefusal: (asked: {
    readonly session: string;
    readonly organization: string;
  }) => Promise<PuniNamedErrorBody | undefined>;
}

export interface PuniSelection {
  readonly person: string;
  readonly session: string;
  readonly organization: string;
}

const notAMember: PuniNamedErrorBody = {
  error: 'not-a-member',
  error_description: 'only a member of the organization selects it',
};

const selectAgain: PuniNamedErrorBody = {
  error: 'self-grant-ended',
  error_description:
    'the self grant ended before its session was renewed: select the organization again',
};

type PuniSelfGrantUse = { readonly used: PuniGrant } | { readonly refusal: PuniNamedErrorBody };

/**
 * What a use does with a self grant whose stored end has passed while its renewed session lives:
 * selection renews it by a versioned replace, every other use refuses it.
 */
type PuniEndedGrant = 'refuse' | { readonly renewBy: PuniGrantRepository['replace'] };

async function lastUseOf(
  { grants }: Pick<PuniLiveSelfGrantPorts, 'grants'>,
  grant: PuniGrant,
): Promise<PuniLastUse | undefined> {
  const use = await grants.useOf(grant.id);
  return use && { at: use.lastUsedAt, idleUntil: grant.idleUntil };
}

/**
 * The one judgement of every use of a self grant: ended past `bounds.expiresAt`, lapsed past
 * `bounds.idleUntil`, and otherwise recorded with the deadlines of a use now. A lapse and the use
 * are each one conditional write, so a lapse that finds a use come between goes on to record this
 * one, and a use that finds the grant lapsed or revoked is refused.
 */
async function useSelfGrant(
  { grants }: Pick<PuniLiveSelfGrantPorts, 'grants'>,
  {
    grant,
    bounds,
    now,
    endedGrant,
  }: {
    readonly grant: PuniGrant;
    readonly bounds: PuniSelfGrantBounds;
    readonly now: Date;
    readonly endedGrant: PuniEndedGrant;
  },
): Promise<PuniSelfGrantUse> {
  const { id } = grant;
  if (bounds.expiresAt <= now) {
    // As a lapse past the idle timeout: no policy lengthened later makes it live again.
    await grants.endSelfGrant({ id, at: now });
    return { refusal: sessionLifetimeEnded };
  }
  if (bounds.idleUntil <= now) {
    const lapsed = await grants.lapse({ id, at: now, unusedSince: bounds.unusedSince });
    if (lapsed === 'lapsed') return { refusal: selfGrantLapsed };
  }
  let live = grant;
  if (grant.expiresAt <= now) {
    if (endedGrant === 'refuse') return { refusal: selectAgain };
    // The session was renewed since: its self grant follows it, as far as the policy allows.
    live = { ...grant, expiresAt: bounds.expiresAt, version: grant.version + 1 };
    if ((await endedGrant.renewBy(live)) === 'stale') {
      throw new PuniGrantChanged({ details: { grant: id } });
    }
  }
  const { expiresAt, usedIdleUntil: idleUntil } = bounds;
  const recorded = await grants.recordUse({ id, at: now, idleUntil, expiresAt });
  return recorded === 'recorded'
    ? { used: { ...live, expiresAt, idleUntil } }
    : { refusal: selfGrantLapsed };
}

/**
 * The session's self grant in the organization, once its organization's session policy, as it is
 * now, has judged it and its last use is moved to now; nothing where it has none, where it lapses
 * here, where its session or lifetime is over, where it ended before its session was renewed, or
 * where a revocation or a lapse came before the write. Every request a self grant admits, a guarded
 * plugin route or a membership change, is such a use.
 */
export async function admitBySelfGrant(
  ports: PuniLiveSelfGrantPorts,
  key: { readonly session: string; readonly organization: string },
): Promise<PuniGrant | undefined> {
  const now = ports.clock.now();
  const grant = await ports.grants.activeSelfGrantOf(key);
  const session = grant && (await ports.sessions.signedInSessionOf(key.session));
  if (grant === undefined || session === undefined || session.expiresAt <= now) return undefined;
  const lastUse = await lastUseOf(ports, grant);
  if (lastUse === undefined) return undefined;
  const { organization } = key;
  const bounds = await ports.selfGrantBounds({ organization, session, lastUse, now });
  const answer = await useSelfGrant(ports, { grant, bounds, now, endedGrant: 'refuse' });
  return 'used' in answer ? answer.used : undefined;
}

/**
 * Makes the session's self grant in the organization, or answers the one it has, as its session
 * policy bounds it. It takes the lock of the organization, which a membership or policy change takes
 * too, and then that of the session, which an end of the person's sign-ins takes before it deletes
 * the session row. A session whose last self grant here went unused for the idle timeout, or that is
 * older than the lifetime, is refused, so that it signs in again.
 */
export function selectOrganization(
  ports: PuniSelectionPorts,
  { person, session, organization }: PuniSelection,
): Promise<{ readonly grant: PuniGrant } | { readonly refusal: PuniNamedErrorBody }> {
  const { clock, grants, ids, locks, memberships, sessions } = ports;
  return ports.transactionRunner.run(async () => {
    await locks.lock(`organization:${organization}`);
    await locks.lock(`session:${session}`);
    const now = clock.now();
    const found = await sessions.signedInSessionOf(session);
    if (found === undefined || found.person !== person || found.expiresAt <= now) {
      return { refusal: sessionEnded };
    }
    const refusal = await ports.selfGrantRefusal({ session, organization });
    if (refusal !== undefined) return { refusal };
    if ((await memberships.byKey({ organization, person })) === undefined) {
      return { refusal: notAMember };
    }
    const key = { session, organization };
    const held = await grants.activeSelfGrantOf(key);
    const lastUse = held ? await lastUseOf(ports, held) : await grants.lastSelfGrantUseOf(key);
    const bounds = await ports.selfGrantBounds({ organization, session: found, lastUse, now });
    const answerOf = async (grant: PuniGrant) => {
      const endedGrant = { renewBy: (renewed: PuniGrant) => grants.replace(renewed) };
      const answer = await useSelfGrant(ports, { grant, bounds, now, endedGrant });
      if (!('used' in answer)) return answer;
      const { used } = answer;
      if (used.audience === ports.selfGrantAudience) return { grant: used };
      // Made before the audience was configured as it is now: its tokens follow the setting.
      const moved = { ...used, audience: ports.selfGrantAudience, version: used.version + 1 };
      if ((await grants.replace(moved)) === 'stale') {
        throw new PuniGrantChanged({ details: { grant: used.id } });
      }
      return { grant: moved };
    };
    if (held !== undefined) return answerOf(held);
    if (bounds.expiresAt <= now) return { refusal: sessionLifetimeEnded };
    if (bounds.idleUntil <= now) return { refusal: selfGrantLapsed };
    const grant: PuniGrant = {
      id: `grant_${ids.unique()}`,
      kind: 'self',
      organization,
      person,
      session,
      ssoConnection: found.ssoConnection,
      scopes: [],
      targets: [],
      audience: ports.selfGrantAudience,
      depth: 0,
      asThemself: false,
      version: 1,
      expiresAt: bounds.expiresAt,
      idleUntil: bounds.usedIdleUntil,
      state: 'active',
    };
    await grants.add(grant);
    return answerOf(grant);
  });
}
