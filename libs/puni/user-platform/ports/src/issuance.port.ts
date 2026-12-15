import type { PuniGrant, PuniGrantId, PuniSubProfile } from '@puni-monorepo/user-platform-domain';

/** An authorization code as oauth-provider's authorize stored it. */
export interface PuniAuthorizationCode {
  /** Of the stored row, which a later code of the same text would not share. */
  readonly id: string;
  /** What the code is stored by, never the code itself. */
  readonly hash: string;
  readonly client: string;
  readonly person: string;
  readonly session: string;
  readonly redirectUri?: string | undefined;
  readonly scopes: readonly string[];
  readonly resources: readonly string[];
  readonly codeChallenge?: string | undefined;
  readonly codeChallengeMethod?: 'S256' | undefined;
  readonly consentReference?: string | undefined;
  readonly expiresAt: Date;
}

export interface PuniAuthorizationCodeRepository {
  byCode(code: string): Promise<PuniAuthorizationCode | undefined>;
  /** By one conditional delete: absent for every caller but the one that removed the row. */
  consume(code: string): Promise<PuniAuthorizationCode | undefined>;
}

export interface PuniConsentedGrantRepository {
  byConsentReference(reference: string): Promise<PuniGrant | undefined>;
}

export interface PuniRefreshFamily {
  readonly id: string;
  readonly grant: PuniGrantId;
  /** Absent for a bearer family. */
  readonly keyThumbprint?: string | undefined;
  /** Absent for a family that began with no authorization code. */
  readonly codeHash?: string | undefined;
  readonly state: 'active' | 'revoked';
}

export interface PuniRefreshTokenRepository {
  addFamily(family: Omit<PuniRefreshFamily, 'id' | 'state'>): Promise<PuniRefreshFamily>;
  /** Answers a new token of `family`; only its digest is stored. */
  issue(family: string, expiresAt: Date): Promise<string>;
  /** By one conditional write; absent for a token spent, expired or unknown. */
  spend(token: string, at: Date): Promise<PuniRefreshFamily | undefined>;
}

/** What an access token says; `sub` and `sub_profile` come from the grant row alone. */
export interface PuniAccessTokenClaims {
  readonly iss: string;
  readonly sub: string;
  readonly sub_profile: PuniSubProfile;
  readonly aud: string;
  readonly iat: number;
  readonly exp: number;
  readonly scope: string;
  readonly client_id?: string | undefined;
  readonly org_id: string;
  readonly puni_grant: PuniGrantId;
  readonly puni_fence: number;
  /** Advisory: the person a delegation acts for. */
  readonly act?: { readonly sub: string } | undefined;
  readonly cnf?: { readonly jkt: string } | undefined;
}

export interface PuniTokenSigner {
  /** Signs with auth's current key, adding a `jti` of its own. */
  sign(claims: PuniAccessTokenClaims): Promise<string>;
}

export interface PuniClientAuthenticator {
  /** Rejects with oauth-provider's own refusal of an unknown client or wrong credentials. */
  authenticate(): Promise<{ readonly client: string }>;
}
