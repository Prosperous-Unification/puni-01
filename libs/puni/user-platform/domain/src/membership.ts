import { type PuniOrganizationRole, permissionsOfRole } from './catalogue';

/** A change that someone asks for of a membership that exists, or of the whole organization. */
type PuniMembershipChangeKind = 'remove' | 'leave' | 'change-role' | 'delete-organization';

export type PuniMembershipRefusalReason = 'not-permitted' | 'member-not-found' | 'last-owner';

export interface PuniMembershipFacts {
  readonly change: PuniMembershipChangeKind;
  /** Of whoever asks; absent where they are no member. */
  readonly actorRole: PuniOrganizationRole | undefined;
  /** Of the member changed; absent where there is no such member. */
  readonly memberRole?: PuniOrganizationRole | undefined;
  readonly newRole?: PuniOrganizationRole | undefined;
  /** How many owners the organization has now. */
  readonly owners: number;
}

function isOwnerLost({ change, memberRole, newRole, owners }: PuniMembershipFacts): boolean {
  if (memberRole !== 'owner' || owners > 1) return false;
  return change !== 'change-role' || newRole !== 'owner';
}

/**
 * Why the change may not be made. Only an owner touches an owner's membership or makes one, and an
 * organization keeps at least one owner while it exists.
 */
export function membershipRefusalReason(
  facts: PuniMembershipFacts,
): PuniMembershipRefusalReason | undefined {
  const { change, actorRole, memberRole, newRole } = facts;
  if (actorRole === undefined) return 'not-permitted';
  if (change === 'delete-organization') {
    return permissionsOfRole(actorRole).includes('organization.delete')
      ? undefined
      : 'not-permitted';
  }
  if (change !== 'leave') {
    if (!permissionsOfRole(actorRole).includes('member.manage')) return 'not-permitted';
    if (memberRole === undefined) return 'member-not-found';
    const touchesOwner = memberRole === 'owner' || newRole === 'owner';
    if (touchesOwner && actorRole !== 'owner') return 'not-permitted';
  }
  return isOwnerLost(facts) ? 'last-owner' : undefined;
}

/** Whether `to` leaves out a permission of `from`, so what rested on `from` may no longer stand. */
export function isDemotion(from: PuniOrganizationRole, to: PuniOrganizationRole): boolean {
  const kept = permissionsOfRole(to);
  return permissionsOfRole(from).some((permission) => !kept.includes(permission));
}
