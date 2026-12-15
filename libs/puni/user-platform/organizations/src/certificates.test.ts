import { describe, expect, test } from 'bun:test';

const notAfter = new Date('2027-01-01T00:00:00Z');
/** Reads each certificate that is not `unreadable`, as auth's reader of X.509 does. */
const certificateReader = {
  factsOf: (encoded: string) =>
    encoded === 'unreadable' ? undefined : { fingerprint: `sha-of-${encoded}`, notAfter },
};

describe('[p10] the signing certificates of a SAML provider', () => {
  test('are each read as their fingerprint and the end of their validity', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { readCertificates } = await import('./index');
    expect(readCertificates({ certificateReader }, ['first', 'second'])).toEqual({
      value: [
        { fingerprint: 'sha-of-first', notAfter },
        { fingerprint: 'sha-of-second', notAfter },
      ],
    });
  });

  test('are refused by their place where one is no certificate', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { readCertificates } = await import('./index');
    expect(readCertificates({ certificateReader }, ['first', 'unreadable'])).toEqual({
      problem: 'signing certificate 2 is no X.509 certificate',
    });
  });
});
