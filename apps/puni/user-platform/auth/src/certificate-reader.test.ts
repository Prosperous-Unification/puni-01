import { createHash } from 'node:crypto';
import { describe, expect, test } from 'bun:test';

/** A signing certificate that openssl makes for `days`, in base64 without its PEM lines. */
function makeCertificate(days: number): string {
  const request = ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', String(days)];
  const names = ['-subj', '/CN=idp.example', '-keyout', '/dev/null'];
  const made = Bun.spawnSync(['openssl', ...request, ...names], { stderr: 'pipe' });
  if (made.exitCode !== 0) throw new Error(`openssl failed: ${made.stderr.toString()}`);
  return made.stdout.toString().replace(/-----[A-Z ]+-----|\s/gu, '');
}

const dayMs = 86_400_000;

describe("[p10] auth's reader of SAML signing certificates", () => {
  test('reads the SHA-256 fingerprint of the DER bytes and the end of validity', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { certificateReader } = await import('./certificate-reader');
    const certificate = makeCertificate(14);
    const facts = certificateReader.factsOf(certificate);
    const fingerprint = createHash('sha256')
      .update(Buffer.from(certificate, 'base64'))
      .digest('hex');
    expect(facts?.fingerprint).toBe(fingerprint);
    expect(Math.round(((facts?.notAfter.getTime() ?? 0) - Date.now()) / dayMs)).toBe(14);
  });

  test('reads nothing of bytes that are no certificate', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { certificateReader } = await import('./certificate-reader');
    expect(certificateReader.factsOf('AAAA')).toBeUndefined();
    expect(
      certificateReader.factsOf(Buffer.from('no certificate').toString('base64')),
    ).toBeUndefined();
  });
});
