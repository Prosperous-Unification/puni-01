import { describe, expect, test } from 'bun:test';

const now = new Date('2026-12-16T12:00:00Z');
const inDays = (days: number) => new Date(now.getTime() + days * 86_400_000);

describe('[p10] the rules of signing certificates and the activity log', () => {
  test('a warning is due on each of its days before the end, late after a missed day, and none once ended', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { dueCertificateWarningOf } = await import('./index');
    expect(dueCertificateWarningOf(inDays(45), now)).toBeUndefined();
    expect(dueCertificateWarningOf(inDays(30.5), now)).toBeUndefined();
    expect(dueCertificateWarningOf(inDays(30), now)).toBe(30);
    expect(dueCertificateWarningOf(inDays(20), now)).toBe(30);
    expect(dueCertificateWarningOf(inDays(14), now)).toBe(14);
    expect(dueCertificateWarningOf(inDays(6.5), now)).toBe(7);
    expect(dueCertificateWarningOf(inDays(1), now)).toBe(1);
    expect(dueCertificateWarningOf(inDays(0.1), now)).toBe(1);
    expect(dueCertificateWarningOf(now, now)).toBeUndefined();
    expect(dueCertificateWarningOf(inDays(-2), now)).toBeUndefined();
  });

  test('a certificate is valid, expiring within 30 days, or expired; a connection with an expired one fails', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { certificateStatusOf, connectionCertificateStatusOf } = await import('./index');
    expect(certificateStatusOf(inDays(31), now)).toBe('valid');
    expect(certificateStatusOf(inDays(30), now)).toBe('expiring');
    expect(certificateStatusOf(now, now)).toBe('expired');
    expect(connectionCertificateStatusOf([])).toBe('healthy');
    expect(connectionCertificateStatusOf(['valid', 'expiring'])).toBe('expiring');
    expect(connectionCertificateStatusOf(['valid', 'expired'])).toBe('failing');
  });

  test('owners and admins read the activity log, members and outsiders do not', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { mayReadActivityLog } = await import('./index');
    expect(mayReadActivityLog('owner')).toBe(true);
    expect(mayReadActivityLog('admin')).toBe(true);
    expect(mayReadActivityLog('member')).toBe(false);
    expect(mayReadActivityLog(undefined)).toBe(false);
  });
});
