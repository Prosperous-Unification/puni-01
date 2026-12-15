import { createHash, X509Certificate } from 'node:crypto';
import type { PuniCertificateReader } from '@puni-monorepo/user-platform-ports';

/**
 * What the TLS library throws for bytes that are no certificate: OpenSSL's `ERR_OSSL_*` under Node
 * and newer Bun, BoringSSL's `routines:OPENSSL_internal:` text under Bun 1.4.5.
 */
function isOpenSslRefusal(cause: unknown): boolean {
  if (!(cause instanceof Error)) return false;
  const code = 'code' in cause && typeof cause.code === 'string' ? cause.code : '';
  return code.startsWith('ERR_OSSL') || /routines:OPENSSL_internal:/u.test(cause.message);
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
