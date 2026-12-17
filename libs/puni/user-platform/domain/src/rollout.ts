import type { PuniRolloutState } from './sso-connections';

export type PuniRolloutMoveRefusalReason = 'rollout-step-skipped' | 'enforcement-not-served';

/**
 * Why the rollout may not move from `from` to `to` by an admin's change of it. Enforcement is turned
 * on and off with preconditions of its own, so neither move is one of these.
 */
export function rolloutMoveRefusalReason(
  from: PuniRolloutState,
  to: PuniRolloutState,
): PuniRolloutMoveRefusalReason | undefined {
  if (from === 'off' && to === 'enforced') return 'rollout-step-skipped';
  if (from === 'enforced' || to === 'enforced') return 'enforcement-not-served';
  return undefined;
}

/** The reminders before a grace date, in days before it; 0 is the date itself. */
const graceReminderDays: readonly number[] = [7, 3, 1, 0];

const dayMs = 86_400_000;

/**
 * The reminder of `graceDate` that `now` has reached: the fewest days before the date that are still
 * no fewer than those left. A job that missed a day sends that day's reminder late, and none comes
 * once the date is a day past.
 */
export function dueGraceReminderOf(graceDate: Date, now: Date): number | undefined {
  const daysLeft = Math.ceil((graceDate.getTime() - now.getTime()) / dayMs);
  if (daysLeft < 0) return undefined;
  return graceReminderDays.filter((days) => days >= daysLeft).at(-1);
}

/**
 * Whether a member is asked to link their identity: only while SSO is available, only where they
 * have none of the organization's yet, and not while a postponement holds, which it does until the
 * grace date.
 */
export function isLinkPromptDue({
  state,
  isLinked,
  graceDate,
  postponedAt,
  now,
}: {
  readonly state: PuniRolloutState;
  readonly isLinked: boolean;
  readonly graceDate: Date | undefined;
  readonly postponedAt: Date | undefined;
  readonly now: Date;
}): boolean {
  if (state !== 'available' || isLinked) return false;
  if (postponedAt === undefined) return true;
  return graceDate !== undefined && now >= graceDate;
}

export type PuniEnforcementRefusalReason =
  | 'rollout-not-available'
  | 'sso-connection-not-active'
  | 'sso-sign-in-required'
  | 'owner-passkey-required';

/**
 * Why SSO may not be enforced, the first that is missing named: SSO available, a connection with a
 * verified domain, the admin's own session signed in through one, and an owner with a passkey, so
 * that a lost identity provider still leaves the owner's recovery.
 */
export function enforcementRefusalReason(facts: {
  readonly state: PuniRolloutState;
  readonly hasActiveConnection: boolean;
  readonly isSignedInBySso: boolean;
  readonly hasOwnerPasskey: boolean;
}): PuniEnforcementRefusalReason | undefined {
  if (facts.state === 'off') return 'rollout-not-available';
  if (!facts.hasActiveConnection) return 'sso-connection-not-active';
  if (!facts.isSignedInBySso) return 'sso-sign-in-required';
  return facts.hasOwnerPasskey ? undefined : 'owner-passkey-required';
}

/** Whether a change leaves an enforcing organization with no owner who has a passkey. */
export function isOwnerPasskeyLost({
  state,
  ownersWithPasskeysLeft,
}: {
  readonly state: PuniRolloutState;
  readonly ownersWithPasskeysLeft: number;
}): boolean {
  return state === 'enforced' && ownersWithPasskeysLeft === 0;
}

export const recoveryLifetimeMs = 3_600_000;

/** How long the link of a recovery's mail confirms it. */
export const recoveryConfirmationLifetimeMs = 15 * 60_000;

/** How auth marks the session that the passkey sign-in of an owner's recovery made. */
export const recoverySignInMethod = 'recovery';

export type PuniRecoverySessionStanding = 'confirming' | 'open' | 'ended';

/**
 * Where the session a recovery's sign-in made stands at `at`: confirming its mailed link until that
 * expires, then open until its recovery's `endsAt`, where one was opened, and ended after either.
 */
export function recoverySessionStandingOf({
  signedInAt,
  endsAt,
  at,
}: {
  readonly signedInAt: Date;
  readonly endsAt: Date | undefined;
  readonly at: Date;
}): PuniRecoverySessionStanding {
  if (endsAt !== undefined) return endsAt > at ? 'open' : 'ended';
  const confirmable = signedInAt.getTime() + recoveryConfirmationLifetimeMs > at.getTime();
  return confirmable ? 'confirming' : 'ended';
}
