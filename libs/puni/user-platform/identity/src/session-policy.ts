import type {
  PuniNamedErrorBody,
  PuniSessionPolicyBody,
} from '@puni-monorepo/user-platform-contracts';
import {
  boundedSessionPolicyOf,
  cappedEndOf,
  idleEndOf,
  maySetSessionPolicy,
  platformSessionPolicy,
  type PuniLastUse,
  type PuniSelfGrantBounds,
  type PuniSessionPolicy,
} from '@puni-monorepo/user-platform-domain';
import type {
  PuniClock,
  PuniLockPort,
  PuniMembershipRepository,
  PuniOrganizationRepository,
  PuniSessionPolicyChangeRepository,
  PuniSessionPolicyRepository,
  PuniSignedInSession,
  PuniTransactionRunner,
} from '@puni-monorepo/user-platform-ports';

export interface PuniSessionPolicyPorts {
  readonly sessionPolicies: PuniSessionPolicyRepository;
}

export interface PuniSessionPolicyChangePorts extends PuniSessionPolicyPorts {
  readonly transactionRunner: PuniTransactionRunner;
  readonly locks: PuniLockPort;
  readonly clock: PuniClock;
  readonly memberships: Pick<PuniMembershipRepository, 'byKey'>;
  readonly organizations: Pick<PuniOrganizationRepository, 'addActivity'>;
  readonly sessionPolicies: PuniSessionPolicyRepository & PuniSessionPolicyChangeRepository;
}

type PuniPolicyAnswer =
  { readonly policy: PuniSessionPolicyBody } | { readonly refusal: PuniNamedErrorBody };

const notAMember: PuniNamedErrorBody = {
  error: 'not-a-member',
  error_description: 'only a member of the organization reads its session policy',
};

const notPermitted: PuniNamedErrorBody = {
  error: 'not-permitted',
  error_description: 'your role in the organization does not permit this',
};

/**
 * The end of a self grant of `session` at `now`: the earliest of the session's expiry, its sign-in
 * plus the policy's lifetime, its last use plus the idle timeout and the idle deadline that use
 * stored. The policy is the organization's as it is now, so a change holds from the next use: a
 * shorter one ends the grant at once, and a longer one never revives a grant whose stored deadline
 * has passed, since it lapsed then. A use stores an idle deadline no later than the lifetime's end,
 * so a grant that reached it stays ended. A session with no self grant there yet has no `lastUse`.
 */
export function effectiveSelfGrantExpiry({
  session,
  lastUse,
  now,
  policy,
}: {
  readonly session: Pick<PuniSignedInSession, 'signedInAt' | 'expiresAt'>;
  readonly lastUse: PuniLastUse | undefined;
  readonly now: Date;
  readonly policy: PuniSessionPolicy;
}): PuniSelfGrantBounds {
  const { signedInAt: from } = session;
  // Cut to the lifetime, not to the session's expiry, which a renewal moves: a grant that reaches
  // its lifetime stays idle by the deadline it stored, however the policy changes after.
  const lifetimeEnd = new Date(from.getTime() + policy.lifetimeSeconds * 1000);
  const usedIdleUntil = idleEndOf({ lastUse: now, policy, expiresAt: lifetimeEnd });
  const idleEnds = lastUse && [idleEndOf({ lastUse: lastUse.at, policy }), lastUse.idleUntil];
  return {
    expiresAt: cappedEndOf({ from, asked: session.expiresAt, policy }),
    idleUntil: idleEnds
      ? new Date(Math.min(...idleEnds.map((end) => end.getTime())))
      : usedIdleUntil,
    usedIdleUntil,
    unusedSince: new Date(now.getTime() - policy.idleTimeoutSeconds * 1000),
  };
}

export async function sessionPolicyOf(
  { sessionPolicies }: PuniSessionPolicyPorts,
  organization: string,
): Promise<PuniSessionPolicy> {
  return (await sessionPolicies.ofOrganization(organization)) ?? platformSessionPolicy;
}

export async function selfGrantBoundsOf(
  ports: PuniSessionPolicyPorts,
  {
    organization,
    ...asked
  }: Omit<Parameters<typeof effectiveSelfGrantExpiry>[0], 'policy'> & {
    readonly organization: string;
  },
): Promise<PuniSelfGrantBounds> {
  return effectiveSelfGrantExpiry({ ...asked, policy: await sessionPolicyOf(ports, organization) });
}

/** The organization's policy, its platform's defaults where it has set none, to a member. */
export async function sessionPolicyShownTo(
  ports: PuniSessionPolicyPorts & Pick<PuniSessionPolicyChangePorts, 'memberships'>,
  { organization, person }: { readonly organization: string; readonly person: string },
): Promise<PuniPolicyAnswer> {
  if ((await ports.memberships.byKey({ organization, person })) === undefined) {
    return { refusal: notAMember };
  }
  return { policy: await sessionPolicyOf(ports, organization) };
}

const wordedPolicy = ({ lifetimeSeconds, idleTimeoutSeconds }: PuniSessionPolicy) =>
  `lifetime ${String(lifetimeSeconds)} s, idle timeout ${String(idleTimeoutSeconds)} s`;

/**
 * Sets the organization's policy, by a member whose role permits it, and logs the change in the same
 * transaction. It takes organization:<id> before it reads the policy it replaces.
 */
export function setSessionPolicy(
  ports: PuniSessionPolicyChangePorts,
  {
    organization,
    person,
    session,
    asked,
  }: {
    readonly organization: string;
    readonly person: string;
    readonly session?: string | undefined;
    readonly asked: PuniSessionPolicy;
  },
): Promise<PuniPolicyAnswer> {
  const { value: policy, problem } = boundedSessionPolicyOf(asked);
  if (policy === undefined) {
    const refusal = { error: 'session-policy-out-of-bounds', error_description: problem };
    return Promise.resolve({ refusal });
  }
  return ports.transactionRunner.run(async () => {
    await ports.locks.lock(`organization:${organization}`);
    const role = (await ports.memberships.byKey({ organization, person }))?.role;
    if (!maySetSessionPolicy(role)) return { refusal: notPermitted };
    const before = await sessionPolicyOf(ports, organization);
    await ports.sessionPolicies.set({ organization, ...policy });
    await ports.organizations.addActivity({
      organization,
      actor: { kind: 'person', id: person },
      session,
      action: 'session-policy.set',
      target: `organization:${organization}`,
      summary: `set the session policy from ${wordedPolicy(before)} to ${wordedPolicy(policy)}`,
      at: ports.clock.now(),
    });
    return { policy };
  });
}
