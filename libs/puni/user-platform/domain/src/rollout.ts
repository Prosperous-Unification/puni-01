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
