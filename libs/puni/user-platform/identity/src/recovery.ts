import {
  type PuniNamedErrorBody,
  type PuniRecoveryBody,
  sessionEnded,
} from '@puni-monorepo/user-platform-contracts';
import {
  type PuniRecoverySessionStanding,
  recoveryLifetimeMs,
  recoverySessionStandingOf,
} from '@puni-monorepo/user-platform-domain';
import type {
  PuniClock,
  PuniLockPort,
  PuniMembershipRepository,
  PuniOrganizationRepository,
  PuniRecoveryRepository,
  PuniRolloutRepository,
  PuniSessionRepository,
  PuniSignedInSessionRepository,
  PuniTransactionRunner,
} from '@puni-monorepo/user-platform-ports';

export interface PuniRecoveryPorts {
  readonly transactionRunner: PuniTransactionRunner;
  readonly locks: PuniLockPort;
  readonly clock: PuniClock;
  readonly memberships: Pick<PuniMembershipRepository, 'byKey'>;
  readonly rollouts: Pick<PuniRolloutRepository, 'stateOf'>;
  readonly sessions: PuniSessionRepository;
  readonly recoveries: Pick<PuniRecoveryRepository, 'open'>;
  readonly organizations: Pick<PuniOrganizationRepository, 'addActivity'>;
}

interface PuniRecoveryAsker {
  readonly organization: string;
  readonly person: string;
}

const notAnOwner: PuniNamedErrorBody = {
  error: 'not-permitted',
  error_description: 'only an owner of the organization recovers it',
};

const notEnforced: PuniNamedErrorBody = {
  error: 'enforcement-not-on',
  error_description:
    'the organization does not enforce SSO, so its owners and admins change its settings without a recovery',
};

/** Why `person` may not recover the organization: only an owner may, and only while it enforces SSO. */
export async function recoveryRefusal(
  ports: Pick<PuniRecoveryPorts, 'memberships' | 'rollouts'>,
  { organization, person }: PuniRecoveryAsker,
): Promise<PuniNamedErrorBody | undefined> {
  if ((await ports.memberships.byKey({ organization, person }))?.role !== 'owner') {
    return notAnOwner;
  }
  return (await ports.rollouts.stateOf(organization)) === 'enforced' ? undefined : notEnforced;
}

/**
 * Opens an owner's recovery once their passkey sign-in and the link mailed to their address are
 * both proven in `session`: for an hour that session may change the organization's SSO connections,
 * enforcement and rollout, and nothing else. It is judged under organization:<id>, which turning
 * enforcement off takes too, and leaves a recovery row and a row of the log.
 */
export function openRecovery(
  ports: PuniRecoveryPorts,
  { session, ...asker }: PuniRecoveryAsker & { readonly session: string },
): Promise<{ readonly recovery: PuniRecoveryBody } | { readonly refusal: PuniNamedErrorBody }> {
  const { organization, person } = asker;
  return ports.transactionRunner.run(async () => {
    await ports.locks.lock(`organization:${organization}`);
    const refusal = await recoveryRefusal(ports, asker);
    if (refusal !== undefined) return { refusal };
    const openedAt = ports.clock.now();
    const found = await ports.sessions.byId(session);
    if (found?.person !== person || found.expiresAt <= openedAt) return { refusal: sessionEnded };
    const endsAt = new Date(openedAt.getTime() + recoveryLifetimeMs);
    await ports.recoveries.open({ organization, owner: person, session, openedAt, endsAt });
    await ports.organizations.addActivity({
      organization,
      actor: { kind: 'person', id: person },
      session,
      action: 'recovery.open',
      target: `organization:${organization}`,
      summary: `opened a recovery by passkey and mailed link, which lets the session change the SSO settings until ${endsAt.toISOString()}`,
      at: openedAt,
    });
    return { recovery: { organization, endsAt: endsAt.toISOString() } };
  });
}

export interface PuniRecoverySessionPorts {
  readonly clock: PuniClock;
  readonly sessions: PuniSignedInSessionRepository;
  readonly recoveries: Pick<PuniRecoveryRepository, 'latestOfSession'>;
}

/**
 * What a request asks of the session that it is: `ending` signs it out or begins another recovery,
 * `confirmation` confirms a recovery's link, `own-session` reads that session itself,
 * `sso-settings` reads or changes the SSO connections, enforcement or rollout of that
 * organization, and `anything` is any other.
 */
export type PuniRecoveryAdmission =
  | { readonly asks: 'ending' | 'confirmation' | 'own-session' | 'anything' }
  | { readonly asks: 'sso-settings'; readonly organization: string };

const admitted: Readonly<Record<PuniRecoverySessionStanding, readonly string[]>> = {
  confirming: ['ending', 'confirmation', 'own-session'],
  open: ['ending', 'confirmation', 'own-session', 'sso-settings'],
  ended: ['ending'],
};

const recoveryConfined: PuniNamedErrorBody = {
  error: 'recovery-session-confined',
  error_description:
    "this session was made for a recovery of an organization's SSO settings: it confirms the mailed link, then for one hour changes only those settings, and nothing else of your account",
};

const recoveryEnded: PuniNamedErrorBody = {
  error: 'recovery-ended',
  error_description:
    'the recovery this session was made for has ended, or its link was not confirmed in time: sign in again',
};

/**
 * Why the session may not do what `admission` says, where a recovery's passkey sign-in made it: it
 * reads itself and confirms its link, and once confirmed reads and changes its organization's SSO
 * settings until the recovery ends; after that it does nothing. Every request is asked this before its route answers it.
 */
export async function recoverySessionRefusal(
  ports: PuniRecoverySessionPorts,
  { session, admission }: { readonly session: string; readonly admission: PuniRecoveryAdmission },
): Promise<PuniNamedErrorBody | undefined> {
  const found = await ports.sessions.signedInSessionOf(session);
  if (found?.isForRecovery !== true) return undefined;
  const recovery = await ports.recoveries.latestOfSession(session);
  const standing = recoverySessionStandingOf({
    signedInAt: found.signedInAt,
    endsAt: recovery?.endsAt,
    at: ports.clock.now(),
  });
  if (!admitted[standing].includes(admission.asks)) {
    return standing === 'ended' ? recoveryEnded : recoveryConfined;
  }
  const isElsewhere =
    admission.asks === 'sso-settings' && admission.organization !== recovery?.organization;
  return isElsewhere ? recoveryConfined : undefined;
}
