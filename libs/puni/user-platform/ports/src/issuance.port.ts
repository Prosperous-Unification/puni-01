import type {
  PuniGrant,
  PuniGrantId,
  PuniSubProfile,
  PuniTarget,
} from '@puni-monorepo/user-platform-domain';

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
  /** What a code is stored by, and its family names once it is spent. */
  hashOf(code: string): Promise<string>;
  byCode(code: string): Promise<PuniAuthorizationCode | undefined>;
  /** By one conditional delete: absent for every caller but the one that removed the row. */
  consume(code: string): Promise<PuniAuthorizationCode | undefined>;
}

export interface PuniConsentedGrantRepository {
  byConsentReference(reference: string): Promise<PuniGrant | undefined>;
}

/** What a person chose on the consent page for one signed authorize request; its id is the reference. */
export interface PuniConsentChoice {
  readonly id: string;
  readonly person: string;
  readonly client: string;
  readonly session: string;
  readonly requestDigest: string;
  readonly organization: string;
  /** With `newAgentName`, absent where the implicit agent is chosen. */
  readonly agent?: string | undefined;
  readonly newAgentName?: string | undefined;
  readonly asThemself: boolean;
  readonly scopes: readonly string[];
  readonly targets: readonly PuniTarget[];
  readonly lifetimeSeconds: number;
  readonly state: 'pending' | 'used';
  readonly expiresAt: Date;
}

export interface PuniConsentChoiceRepository {
  add(choice: PuniConsentChoice): Promise<void>;
  byId(id: string): Promise<PuniConsentChoice | undefined>;
  pendingOf(request: {
    readonly session: string;
    readonly requestDigest: string;
  }): Promise<PuniConsentChoice | undefined>;
  removePending(request: {
    readonly session: string;
    readonly requestDigest: string;
  }): Promise<void>;
  /** By one conditional write: `taken` where it was not pending. */
  markUsed(id: string): Promise<'used' | 'taken'>;
}

/** How a client came to auth: described by a metadata document at its id, or registered (RFC 7591). */
export type PuniClientOrigin = 'metadata-document' | 'registration';

export interface PuniClientOriginRepository {
  /** Absent where no client has the id. */
  originOf(client: string): Promise<PuniClientOrigin | undefined>;
}

/** Whether an organization's members may consent to clients that registered themselves. */
export type PuniDcrSetting = 'allowed' | 'refused';

export interface PuniDcrSettingRepository {
  /** Absent where no organization has the id. */
  dcrSettingOf(organization: string): Promise<PuniDcrSetting | undefined>;
  saveDcrSetting(setting: {
    readonly organization: string;
    readonly dcr: PuniDcrSetting;
  }): Promise<void>;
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
  /** Spent or not, so that a second use is told from an unknown token. */
  stateOf(token: string): Promise<PuniRefreshTokenState | undefined>;
  familiesOfCode(codeHash: string): Promise<readonly PuniRefreshFamily[]>;
  revokeFamily(family: string): Promise<void>;
  revokeFamiliesOfKey(key: {
    readonly grant: PuniGrantId;
    readonly keyThumbprint: string;
  }): Promise<void>;
  revokeFamiliesOfGrants(grants: readonly PuniGrantId[]): Promise<void>;
}

/** What introspection reads of the families an access token comes from. */
export interface PuniGrantFamilyRepository {
  familiesOfGrant(grant: PuniGrantId): Promise<readonly PuniRefreshFamily[]>;
}

export interface PuniRefreshTokenState {
  readonly family: PuniRefreshFamily;
  readonly spentAt?: Date | undefined;
}

/** Advisory: an exchange's chain, its parent agent outermost and the person innermost. */
export interface PuniActor {
  readonly sub: string;
  readonly act?: PuniActor | undefined;
}

/**
 * What an access token says; `sub` and `sub_profile` come from the grant row alone, `act` from its
 * chain.
 */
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
  /** The bearer refresh family the token was issued with; a bound token is judged by its key. */
  readonly puni_family?: string | undefined;
  readonly act?: PuniActor | undefined;
  readonly cnf?: { readonly jkt: string } | undefined;
}

export interface PuniTokenSigner {
  /** Signs with auth's current key, adding a `jti` of its own. */
  sign(claims: PuniAccessTokenClaims): Promise<string>;
}

export interface PuniSubjectTokenVerifier {
  /** Absent for a token that auth's keys and issuer do not prove, or whose claims are not its. */
  claimsOf(token: string): Promise<PuniAccessTokenClaims | undefined>;
}

export interface PuniClientAuthenticator {
  /** Rejects with oauth-provider's own refusal of an unknown client or wrong credentials. */
  authenticate(): Promise<{ readonly client: string }>;
}
