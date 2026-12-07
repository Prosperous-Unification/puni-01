/**
 * The certificate authorities the proxy server's collectors trust (proxy plan decision 29):
 * `platform` signs the certificates servers send their telemetry with, and `sessions` signs the
 * agent host's, so a server holding a platform certificate can't write the session stream.
 */
export const authorityNames = ['platform', 'sessions'] as const;

/** One of the {@link authorityNames}. */
export type PuniAuthorityName = (typeof authorityNames)[number];

/** What a certificate is for: a sender proving who it is, or a collector serving on an address. */
export type PuniCertificateUse = 'client' | 'server';

/** What issuing a certificate needs: its name, who signs it, its use, and a server's addresses. */
export interface PuniCertificateIssueRequest {
  readonly name: string;
  readonly authority: PuniAuthorityName;
  readonly use: PuniCertificateUse;
  readonly addresses: readonly string[];
}

/** Where a made certificate and its key are. */
export interface PuniIssuedCertificate {
  readonly certificate: string;
  readonly key: string;
}

/** The owner's certificate authorities on this machine, and the certificates they issued. */
export interface PuniCertificatesResource {
  /** The directory everything is kept in, readable only by its owner. */
  directory(): string;
  /**
   * Makes the authority `name`, its key kept beside its certificate.
   *
   * @throws when it already exists, so an authority is never replaced by accident.
   */
  makeAuthority(name: PuniAuthorityName): PuniIssuedCertificate;
  /**
   * Issues a certificate signed by its authority.
   *
   * @throws when the authority doesn't exist, the name isn't a node name, a server certificate
   *   names no address, or a certificate of that name already exists.
   */
  issue(request: PuniCertificateIssueRequest): PuniIssuedCertificate;
}
