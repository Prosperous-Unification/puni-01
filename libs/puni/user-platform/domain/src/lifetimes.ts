import type { PuniValueOrProblem } from '@puni-monorepo/shared-failures';
import { accessCatalogue, type PuniOrganizationRole } from './catalogue';
import type { PuniGrant } from './grant';

/** An organization's session policy, which bounds its self grants and delegations alike. */
export interface PuniSessionPolicy {
  readonly lifetimeSeconds: number;
  readonly idleTimeoutSeconds: number;
}

/** What an organization without a policy row of its own gets. */
export const platformSessionPolicy: PuniSessionPolicy = {
  lifetimeSeconds: 604_800,
  idleTimeoutSeconds: 86_400,
};

const sessionPolicyBounds: Readonly<
  Record<keyof PuniSessionPolicy, { readonly least: number; readonly most: number }>
> = {
  lifetimeSeconds: { least: 300, most: 2_592_000 },
  idleTimeoutSeconds: { least: 300, most: 604_800 },
};

/** `asked`, where each of its values is a whole number of seconds within `sessionPolicyBounds`. */
export function boundedSessionPolicyOf(
  asked: PuniSessionPolicy,
): PuniValueOrProblem<PuniSessionPolicy> {
  for (const name of ['lifetimeSeconds', 'idleTimeoutSeconds'] as const) {
    const { least, most } = sessionPolicyBounds[name];
    const value = asked[name];
    if (!Number.isInteger(value) || value < least || value > most) {
      return {
        problem: `${name} must be a whole number of seconds from ${String(least)} to ${String(most)}`,
      };
    }
  }
  return {
    value: { lifetimeSeconds: asked.lifetimeSeconds, idleTimeoutSeconds: asked.idleTimeoutSeconds },
  };
}

export function maySetSessionPolicy(role: PuniOrganizationRole | undefined): boolean {
  return role !== undefined && accessCatalogue.roles[role].includes('session-policy.manage');
}

/** A grant's last use and the idle deadline that use stored, by the policy of its time. */
export interface PuniLastUse {
  readonly at: Date;
  readonly idleUntil: Date;
}

/** How its organization's policy bounds a self grant at one moment. */
export interface PuniSelfGrantBounds {
  /** The earlier of its session's expiry and its sign-in plus the lifetime. */
  readonly expiresAt: Date;
  /** The earlier of its last use plus the idle timeout and the deadline that use stored. */
  readonly idleUntil: Date;
  /** Now plus the idle timeout, which a use now stores. */
  readonly usedIdleUntil: Date;
  /** A last use at or before it is idle now, which the conditional write of a lapse matches. */
  readonly unusedSince: Date;
}

export const delegationDefaultSeconds = 86_400;
export const delegationMostSeconds = 2_592_000;

/** The end of a grant made at `from`: `asked`, cut to the policy's lifetime and to its parent's end. */
export function cappedEndOf({
  from,
  asked,
  policy,
  parentEnds,
}: {
  readonly from: Date;
  readonly asked: Date;
  readonly policy: PuniSessionPolicy;
  readonly parentEnds?: Date | undefined;
}): Date {
  const ends = [asked.getTime(), from.getTime() + policy.lifetimeSeconds * 1000];
  if (parentEnds !== undefined) ends.push(parentEnds.getTime());
  return new Date(Math.min(...ends));
}

/**
 * When a grant last used at `lastUse` lapses for want of another use, never after `expiresAt` where
 * that is given; a self grant's end follows its session's renewal, so its idle deadline is not cut.
 */
export function idleEndOf({
  lastUse,
  policy,
  expiresAt,
}: {
  readonly lastUse: Date;
  readonly policy: PuniSessionPolicy;
  readonly expiresAt?: Date | undefined;
}): Date {
  const idle = lastUse.getTime() + policy.idleTimeoutSeconds * 1000;
  return new Date(Math.min(idle, expiresAt?.getTime() ?? idle));
}

export function isIdleLapsed({ idleUntil }: Pick<PuniGrant, 'idleUntil'>, now: Date): boolean {
  return idleUntil <= now;
}

/** How long auth's event feed keeps an event, for a resume; a day, as a delegation's default. */
export const feedRetentionSeconds = 86_400;

/** The time the daily job prunes the feed's events before, at `now`. */
export function feedPruneBeforeOf(now: Date): Date {
  return new Date(now.getTime() - feedRetentionSeconds * 1000);
}
