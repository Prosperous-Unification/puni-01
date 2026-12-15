import type {
  PuniTokenRequest,
  PuniTokenResponseBody,
} from '@puni-monorepo/user-platform-contracts';
import type {
  PuniAuthorizationCodeRepository,
  PuniClientAuthenticator,
  PuniClock,
  PuniConsentedGrantRepository,
  PuniGrantRepository,
  PuniRefreshTokenRepository,
  PuniSessionRepository,
  PuniTokenSigner,
  PuniTransactionRunner,
} from '@puni-monorepo/user-platform-ports';

export interface PuniIssuancePorts {
  readonly transactionRunner: PuniTransactionRunner;
  readonly clock: PuniClock;
  readonly sessions: PuniSessionRepository;
  readonly grants: Pick<PuniGrantRepository, 'byId'>;
  readonly consentedGrants: PuniConsentedGrantRepository;
  readonly refreshTokens: PuniRefreshTokenRepository;
  /** Auth's issuer, which every token and the metadata name. */
  readonly issuer: string;
}

/** What only the request's own context gives: oauth-provider's client check and codes, jwt()'s key. */
export interface PuniTokenRequestPorts {
  readonly clientAuthenticator: PuniClientAuthenticator;
  readonly authorizationCodes: PuniAuthorizationCodeRepository;
  readonly tokenSigner: PuniTokenSigner;
}

export type PuniGrantContext = PuniIssuancePorts &
  Omit<PuniTokenRequestPorts, 'clientAuthenticator'> & {
    /** The client oauth-provider authenticated. */
    readonly client: string;
  };

export type PuniGrantHandler = (
  context: PuniGrantContext,
  request: PuniTokenRequest,
) => Promise<PuniTokenResponseBody>;
