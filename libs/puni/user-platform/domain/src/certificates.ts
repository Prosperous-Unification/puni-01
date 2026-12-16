import { accessCatalogue, type PuniOrganizationRole } from './catalogue';

/** The warnings before a signing certificate's end, in days before it. */
export const certificateWarningDays: readonly number[] = [30, 14, 7, 1];

const dayMs = 86_400_000;

export type PuniCertificateStatus = 'valid' | 'expiring' | 'expired';

/** A connection fails while any of its signing certificates has ended, until it is replaced. */
export type PuniConnectionCertificateStatus = 'healthy' | 'expiring' | 'failing';

function daysLeftOf(notAfter: Date, now: Date): number {
  return Math.ceil((notAfter.getTime() - now.getTime()) / dayMs);
}

/**
 * The warning `now` has reached: the fewest days that are still no fewer than those left. A job that
 * missed a day warns late, and none comes once the certificate has ended.
 */
export function dueCertificateWarningOf(notAfter: Date, now: Date): number | undefined {
  const daysLeft = daysLeftOf(notAfter, now);
  if (daysLeft <= 0) return undefined;
  return certificateWarningDays.filter((days) => days >= daysLeft).at(-1);
}

export function certificateStatusOf(notAfter: Date, now: Date): PuniCertificateStatus {
  const daysLeft = daysLeftOf(notAfter, now);
  if (daysLeft <= 0) return 'expired';
  return daysLeft <= (certificateWarningDays[0] ?? 0) ? 'expiring' : 'valid';
}

export function connectionCertificateStatusOf(
  statuses: readonly PuniCertificateStatus[],
): PuniConnectionCertificateStatus {
  if (statuses.includes('expired')) return 'failing';
  return statuses.includes('expiring') ? 'expiring' : 'healthy';
}

export function mayReadActivityLog(role: PuniOrganizationRole | undefined): boolean {
  return role !== undefined && accessCatalogue.roles[role].includes('activity-log.read');
}
