import type { PuniValueOrProblem } from '@puni-monorepo/shared-failures';
import type {
  PuniCertificateFacts,
  PuniCertificateReader,
} from '@puni-monorepo/user-platform-ports';

/** Of each signing certificate, its fingerprint and end; a refusal names the first unreadable one. */
export function readCertificates(
  { certificateReader }: { readonly certificateReader: PuniCertificateReader },
  signingCertificates: readonly string[],
): PuniValueOrProblem<readonly PuniCertificateFacts[]> {
  const facts: PuniCertificateFacts[] = [];
  for (const [index, certificate] of signingCertificates.entries()) {
    const read = certificateReader.factsOf(certificate);
    if (read === undefined) {
      return { problem: `signing certificate ${String(index + 1)} is no X.509 certificate` };
    }
    facts.push(read);
  }
  return { value: facts };
}
