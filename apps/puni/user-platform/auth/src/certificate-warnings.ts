import {
  type PuniCertificateWarningPorts,
  warnExpiringCertificates,
} from '@puni-monorepo/user-platform-organizations';

/** The daily job's warnings of ending signing certificates, with the ports a test holds them at. */
export function certificateWarningsOf(
  ports: Omit<PuniCertificateWarningPorts, 'idpCertificates'>,
  idpCertificates: PuniCertificateWarningPorts['idpCertificates'],
) {
  const certificateWarningPorts: PuniCertificateWarningPorts = { ...ports, idpCertificates };
  return {
    certificateWarningPorts,
    warnExpiringCertificates: () => warnExpiringCertificates(certificateWarningPorts),
  };
}
