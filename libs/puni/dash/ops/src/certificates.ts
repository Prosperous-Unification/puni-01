/** Two, so a server holding a platform certificate can't write the session stream. */
export const authorityNames = ['platform', 'sessions'] as const;

export type PuniAuthorityName = (typeof authorityNames)[number];

export type PuniCertificateUse = 'client' | 'server';

export interface PuniCertificateSpec {
  readonly name: string;
  readonly authority: PuniAuthorityName;
  readonly use: PuniCertificateUse;
  readonly addresses: readonly string[];
}

export interface PuniIssuedCertificate {
  readonly certificate: string;
  readonly key: string;
}

export interface PuniCertificatesResource {
  directory(): string;
  /** @throws when it already exists, so an authority is never replaced by accident. */
  makeAuthority(name: PuniAuthorityName): PuniIssuedCertificate;
  issue(spec: PuniCertificateSpec): PuniIssuedCertificate;
}
