import type { PuniOrganizationRole } from '@puni-monorepo/user-platform-domain';

export interface PuniPerson {
  readonly id: string;
  readonly name: string;
  readonly email: string;
  readonly emailVerified: boolean;
}

export interface PuniPersonRepository {
  add(person: PuniPerson): Promise<void>;
  byId(id: string): Promise<PuniPerson | undefined>;
  byEmail(email: string): Promise<PuniPerson | undefined>;
}

export interface PuniOrganization {
  readonly id: string;
  readonly name: string;
  /** Unique among organizations. */
  readonly slug: string;
}

/** Who made an administrative change: a person, a SCIM connection's directory or a job of auth's. */
export type PuniActivityActor =
  | { readonly kind: 'person' | 'scim-connection'; readonly id: string }
  | { readonly kind: 'system' };

/** One row of an organization's activity log, which nothing edits or deletes. */
export interface PuniActivity {
  readonly organization: string;
  readonly actor: PuniActivityActor;
  /** The session the person acted in, where one did. */
  readonly session?: string | undefined;
  readonly action: string;
  /** What was changed, as `member:<person>` or `organization:<id>`. */
  readonly target: string;
  /** Holds no secret. */
  readonly summary: string;
  readonly at: Date;
}

/** Rows of one organization; each other field left out matches every row. */
export interface PuniActivityFilter {
  readonly organization: string;
  readonly action?: string | undefined;
  readonly actor?: PuniActivityActor | undefined;
  /** At or after. */
  readonly from?: Date | undefined;
  /** Before. */
  readonly to?: Date | undefined;
  readonly limit: number;
}

/** The activity log is an organization's, so its rows outlive the organization's row. */
export interface PuniOrganizationRepository {
  add(organization: PuniOrganization): Promise<void>;
  byId(id: string): Promise<PuniOrganization | undefined>;
  /** Removes it with its members, invitations and settings. */
  remove(id: string): Promise<void>;
  addActivity(activity: PuniActivity): Promise<void>;
  /** In the order they happened. */
  activityOf(organization: string): Promise<readonly PuniActivity[]>;
  hasActivity(key: Pick<PuniActivity, 'organization' | 'action' | 'target'>): Promise<boolean>;
  /** The newest first. */
  activityMatching(filter: PuniActivityFilter): Promise<readonly PuniActivity[]>;
}

export interface PuniMembershipKey {
  readonly organization: string;
  readonly person: string;
}

export interface PuniMembership extends PuniMembershipKey {
  readonly role: PuniOrganizationRole;
}

export interface PuniMembershipRepository {
  add(membership: PuniMembership): Promise<void>;
  byKey(key: PuniMembershipKey): Promise<PuniMembership | undefined>;
  ofOrganization(organization: string): Promise<readonly PuniMembership[]>;
  ofPerson(person: string): Promise<readonly PuniMembership[]>;
  replace(membership: PuniMembership): Promise<void>;
  remove(key: PuniMembershipKey): Promise<void>;
}

export interface PuniInvitation {
  readonly id: string;
  readonly organization: string;
  readonly email: string;
  readonly role: PuniOrganizationRole;
  readonly state: 'pending' | 'accepted' | 'rejected' | 'canceled';
  readonly expiresAt: Date;
}

export interface PuniInvitationRepository {
  byId(id: string): Promise<PuniInvitation | undefined>;
  /** Marks it accepted in one write that matches only a pending one. */
  accept(id: string): Promise<'accepted' | 'not-pending'>;
}
