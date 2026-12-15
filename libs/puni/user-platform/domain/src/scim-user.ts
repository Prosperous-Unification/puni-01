import { accessCatalogue, type PuniOrganizationRole } from './catalogue';
import { type PuniNamedRefusal, refuse } from './sso-sign-in';

/** What a user that an organization's directory sends comes to. */
export type PuniScimResolution =
  | { readonly outcome: 'create' }
  | { readonly outcome: 'link'; readonly person: string }
  | PuniNamedRefusal;

export interface PuniScimFacts {
  readonly organization: string;
  /** For each address the directory gives, the organization that holds its domain, verified now. */
  readonly domainHolders: readonly (string | undefined)[];
  /** The person whose account has the address the new account would get. */
  readonly addressOwner: { readonly id: string; readonly isMember: boolean } | undefined;
}

/**
 * Whoever runs a directory can send any address, so it creates nobody outside the organization's
 * own domains, and an account that is there already is joined only where its person is a member.
 */
export function decideScimUser({
  organization,
  domainHolders,
  addressOwner,
}: PuniScimFacts): PuniScimResolution {
  if (domainHolders.some((holder) => holder !== organization)) {
    return refuse(
      'scim-email-outside-domains',
      'the user name and every email address must be at a verified domain of the organization',
    );
  }
  if (addressOwner === undefined) return { outcome: 'create' };
  if (addressOwner.isMember) return { outcome: 'link', person: addressOwner.id };
  return refuse(
    'scim-account-not-member',
    'an account has this email address, whose person is no member of the organization: invite them first',
  );
}

/** The roles a directory gives: never `owner`, which an owner gives by hand. */
export type PuniScimRole = Exclude<PuniOrganizationRole, 'owner'>;

export function mayManageScim(role: PuniOrganizationRole | undefined): boolean {
  return role !== undefined && accessCatalogue.roles[role].includes('scim.manage');
}

/** A group gives the role its display name names; any other group, `owner` too, gives none. */
export function roleOfScimGroup(displayName: string): PuniScimRole | undefined {
  const named = displayName.trim().toLowerCase();
  return named === 'admin' || named === 'member' ? named : undefined;
}

/** The role of a person the directory holds active, by those its groups give. */
export function scimRoleOf(given: readonly string[]): PuniScimRole {
  return given.includes('admin') ? 'admin' : 'member';
}

/**
 * Whether the directory may move a person to an address: only to one at a verified domain of its
 * organization, as for a person it creates, so the address stays proven.
 */
export function decideScimAddressChange({
  organization,
  domainHolder,
}: {
  readonly organization: string;
  readonly domainHolder: string | undefined;
}): { readonly outcome: 'keep-verified' } | PuniNamedRefusal {
  if (domainHolder === organization) return { outcome: 'keep-verified' };
  return refuse(
    'scim-email-outside-domains',
    'the new email address must be at a verified domain of the organization, so the old one stays',
  );
}
