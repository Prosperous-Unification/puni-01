import { createHash, X509Certificate } from 'node:crypto';
import type { PuniCertificateReader } from '@puni-monorepo/user-platform-ports';

/** What OpenSSL throws for bytes that are no certificate, under Bun as under Node. */
function isOpenSslRefusal(cause: unknown): boolean {
  return (
    cause instanceof Error &&
    'code' in cause &&
    typeof cause.code === 'string' &&
    cause.code.startsWith('ERR_OSSL')
  );
}

/** Reads a certificate by the runtime's X.509 parser; its fingerprint is SHA-256 of its DER bytes. */
export const certificateReader: PuniCertificateReader = {
  factsOf(encoded) {
    const bytes = Buffer.from(encoded, 'base64');
    let notAfter: Date;
    try {
      notAfter = new X509Certificate(bytes).validToDate;
    } catch (cause) {
      if (isOpenSslRefusal(cause)) return undefined;
      throw cause;
    }
    return { fingerprint: createHash('sha256').update(bytes).digest('hex'), notAfter };
  },
};
