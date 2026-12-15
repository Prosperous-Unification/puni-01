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

/** When a grant last used at `lastUse` lapses for want of another use, never after it ends. */
export function idleEndOf({
  lastUse,
  policy,
  expiresAt,
}: {
  readonly lastUse: Date;
  readonly policy: PuniSessionPolicy;
  readonly expiresAt: Date;
}): Date {
  const idle = lastUse.getTime() + policy.idleTimeoutSeconds * 1000;
  return new Date(Math.min(idle, expiresAt.getTime()));
}

export function isIdleLapsed({ idleUntil }: Pick<PuniGrant, 'idleUntil'>, now: Date): boolean {
  return idleUntil <= now;
}
