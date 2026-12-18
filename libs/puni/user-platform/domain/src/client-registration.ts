import type { PuniOrganizationRole } from './catalogue';

/** Owners and admins turn off and on whether members consent to clients that registered themselves. */
export function maySetDcrSetting(role: PuniOrganizationRole | undefined): boolean {
  return role === 'owner' || role === 'admin';
}
