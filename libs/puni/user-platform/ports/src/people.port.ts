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

export interface PuniOrganizationRepository {
  add(organization: PuniOrganization): Promise<void>;
  byId(id: string): Promise<PuniOrganization | undefined>;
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
