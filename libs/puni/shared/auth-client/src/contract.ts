import type { PuniKeyHandle } from './key-handle';

/** A key a file holds, and the file: its path is the key reference a credential names. */
export interface PuniKeyFile {
  readonly signer: PuniKeyHandle;
  readonly reference: string;
}

/**
 * Each method fails with PuniKeyFileExposed where others may read the file, and with
 * PuniKeyFileUnreadable where it holds no private P-256 JWK.
 */
export interface PuniKeyFiles {
  /** Makes the key where the file is missing: for a sign-in, which starts a key's life. */
  openKey(path: string): Promise<PuniKeyFile>;
  /** Opens only a key that is there; fails with PuniKeyFileMissing where the file is missing. */
  openExistingKey(path: string): Promise<PuniKeyFile>;
}

/** All a credential file holds: never a person token, a refresh token or the private key. */
export interface PuniAgentCredential {
  readonly token: string;
  readonly key: string;
}

export interface PuniCredentialFiles {
  defaultDirectory(): string;
  writeCredential(path: string, credential: PuniAgentCredential): Promise<void>;
  /** Undefined where no file is; fails with PuniCredentialFileUnreadable where puni wrote no such file. */
  credentialAt(path: string): Promise<PuniAgentCredential | undefined>;
}

/** An agent's ask for a delegation by the device flow (RFC 8628), as R19 names its fields. */
export interface PuniDeviceCodeRequest {
  readonly authUrl: string;
  readonly client: string;
  readonly resource: string;
  readonly scope: string;
  readonly agent: { readonly existing: string } | { readonly newName: string };
  readonly targets: readonly string[];
  readonly lifetimeSeconds?: number | undefined;
  readonly hostName?: string | undefined;
}

export interface PuniDeviceCode {
  readonly deviceCode: string;
  readonly userCode: string;
  readonly verificationUri: string;
  readonly verificationUriComplete?: string | undefined;
  readonly expiresInSeconds: number;
  readonly intervalSeconds: number;
  /** Where auth's RFC 8414 document says the code is redeemed. */
  readonly tokenEndpoint: string;
}

export interface PuniAgentToken {
  readonly accessToken: string;
  readonly tokenType: string;
  /** Undefined where auth names none: RFC 6749 5.1 recommends `expires_in` but does not require it. */
  readonly expiresInSeconds?: number | undefined;
  readonly scope?: string | undefined;
}

/** An OAuth error answer, as `error` and `error_description` carry it. */
export interface PuniOAuthRefusal {
  readonly error: string;
  readonly description: string;
}

/**
 * What a request to auth or a resource came to: its value, an OAuth refusal, or no usable answer,
 * which says whether anything answered at all.
 */
export type PuniAuthAnswer<Value> =
  | { readonly value: Value }
  | { readonly refusal: PuniOAuthRefusal }
  | {
      readonly unanswered: string;
      /**
       * True where nothing answered at all (a network failure or a timeout), which a poll asks
       * again; absent where an answer came that is not the one asked for.
       */
      readonly unreached?: true;
    };

export interface PuniResourceAnswer {
  readonly status: number;
  readonly body: string;
  readonly challenge?: string | undefined;
}

export interface PuniDeviceClient {
  requestDeviceCode(
    request: PuniDeviceCodeRequest,
    key: PuniKeyHandle,
  ): Promise<PuniAuthAnswer<PuniDeviceCode>>;
  redeemDeviceCode(
    redemption: {
      readonly code: PuniDeviceCode;
      readonly client: string;
      readonly resource: string;
    },
    key: PuniKeyHandle,
  ): Promise<PuniAuthAnswer<PuniAgentToken>>;
  /** A request with the token and a new proof of `key` over it, as RFC 9449 7 has it. */
  sendWithProof(
    request: { readonly address: string; readonly method: string; readonly json?: unknown },
    token: string,
    key: PuniKeyHandle,
  ): Promise<PuniAuthAnswer<PuniResourceAnswer>>;
}
