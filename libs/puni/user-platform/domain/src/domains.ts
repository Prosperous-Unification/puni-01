import { accessCatalogue, type PuniOrganizationRole } from './catalogue';

/** The longest string one TXT record holds, which a challenge must fit. */
export const txtStringBytes = 255;

export const lapseDays = 7;

const dayMs = 86_400_000;

export function mayManageDomains(role: PuniOrganizationRole | undefined): boolean {
  return role !== undefined && accessCatalogue.roles[role].includes('domain.manage');
}

export function mayDecideJoinRequests(role: PuniOrganizationRole | undefined): boolean {
  return role !== undefined && accessCatalogue.roles[role].includes('member.manage');
}

export function challengeRecordNameOf(domain: string): string {
  return `_puni-challenge.${domain}`;
}

/** One that ends with it counts: the DNS adapter joins a part of 255 bytes to the next. */
export function isChallengeFound(records: readonly string[], challenge: string): boolean {
  return records.some((record) => record === challenge || record.endsWith(challenge));
}

export function isLapseDue({
  missingSince,
  now,
}: {
  readonly missingSince: Date | undefined;
  readonly now: Date;
}): boolean {
  return missingSince !== undefined && now.getTime() - missingSince.getTime() >= lapseDays * dayMs;
}
