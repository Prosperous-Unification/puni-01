import { type PuniNamedErrorBody, sessionEnded } from '@puni-monorepo/user-platform-contracts';
import type { PuniGrant } from '@puni-monorepo/user-platform-domain';
import type {
  PuniClock,
  PuniGrantRepository,
  PuniGrantUseRepository,
  PuniIds,
  PuniLockPort,
  PuniMembershipRepository,
  PuniOrganizationGrantRepository,
  PuniSessionRepository,
  PuniTransactionRunner,
} from '@puni-monorepo/user-platform-ports';
import { PuniGrantChanged, PuniSelfGrantUseRefused } from './failures';

export interface PuniLiveSelfGrantPorts {
  readonly clock: PuniClock;
  readonly sessions: Pick<PuniSessionRepository, 'byId'>;
  readonly grants: Pick<PuniOrganizationGrantRepository, 'activeSelfGrantOf'>;
}

/**
 * `grants.replace` renews the self grant of a session renewed since it was made, and
 * `grants.recordUse` moves the last use of the one selection answers.
 */
export interface PuniSelectionPorts extends PuniLiveSelfGrantPorts {
  readonly transactionRunner: PuniTransactionRunner;
  readonly locks: PuniLockPort;
  readonly ids: PuniIds;
  readonly memberships: Pick<PuniMembershipRepository, 'byKey'>;
  readonly grants: Pick<PuniOrganizationGrantRepository, 'activeSelfGrantOf'> &
    Pick<PuniGrantUseRepository, 'recordUse'> &
    Pick<PuniGrantRepository, 'add' | 'replace'>;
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

/** The session's self grant in the organization, while it is active and its session row lives. */
export async function liveSelfGrantOf(
  { clock, sessions, grants }: PuniLiveSelfGrantPorts,
  key: { readonly session: string; readonly organization: string },
): Promise<PuniGrant | undefined> {
  const grant = await grants.activeSelfGrantOf(key);
  if (grant === undefined) return undefined;
  const now = clock.now();
  const session = await sessions.byId(key.session);
  if (session === undefined || session.expiresAt <= now || grant.expiresAt <= now) return undefined;
  return grant;
}

interface PuniSelfGrantUsePorts extends PuniLiveSelfGrantPorts {
  readonly grants: Pick<PuniOrganizationGrantRepository, 'activeSelfGrantOf'> &
    Pick<PuniGrantUseRepository, 'recordUse'>;
}

/**
 * The session's live self grant in the organization, once its last use is moved to now; nothing
 * where it has none, or where a revocation or its end came before the write.
 */
export async function admitBySelfGrant(
  ports: PuniSelfGrantUsePorts,
  key: { readonly session: string; readonly organization: string },
): Promise<PuniGrant | undefined> {
  const grant = await liveSelfGrantOf(ports, key);
  if (grant === undefined) return undefined;
  const used = await ports.grants.recordUse({ id: grant.id, at: ports.clock.now() });
  return used === 'recorded' ? grant : undefined;
}

/**
 * Makes the session's self grant in the organization, or answers the one it has. It takes the lock
 * of the organization, which a membership change takes too, and then that of the session, which an
 * end of the person's sign-ins takes before it deletes the session row.
 */
export function selectOrganization(
  ports: PuniSelectionPorts,
  { person, session, organization }: PuniSelection,
): Promise<{ readonly grant: PuniGrant } | { readonly refusal: PuniNamedErrorBody }> {
  const { clock, grants, ids, locks, memberships, sessions } = ports;
  return ports.transactionRunner.run(async () => {
    await locks.lock(`organization:${organization}`);
    await locks.lock(`session:${session}`);
    const found = await sessions.byId(session);
    if (found === undefined || found.person !== person || found.expiresAt <= clock.now()) {
      return { refusal: sessionEnded };
    }
    const refusal = await ports.selfGrantRefusal({ session, organization });
    if (refusal !== undefined) return { refusal };
    if ((await memberships.byKey({ organization, person })) === undefined) {
      return { refusal: notAMember };
    }
    const held = await grants.activeSelfGrantOf({ session, organization });
    const used = async (grant: PuniGrant) => {
      if ((await grants.recordUse({ id: grant.id, at: clock.now() })) === 'idle') {
        throw new PuniSelfGrantUseRefused({ details: { grant: grant.id } });
      }
      return { grant };
    };
    if (held !== undefined && held.expiresAt.getTime() >= found.expiresAt.getTime())
      return used(held);
    if (held !== undefined) {
      // The session was renewed since: its self grant lives as long as its row, so it follows.
      const renewed = {
        ...held,
        expiresAt: found.expiresAt,
        idleUntil: found.expiresAt,
        version: held.version + 1,
      };
      if ((await grants.replace(renewed)) === 'stale') {
        throw new PuniGrantChanged({ details: { grant: held.id } });
      }
      return used(renewed);
    }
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
      expiresAt: found.expiresAt,
      idleUntil: found.expiresAt,
      state: 'active',
    };
    await grants.add(grant);
    return used(grant);
  });
}
