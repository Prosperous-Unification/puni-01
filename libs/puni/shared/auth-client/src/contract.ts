import type { PuniKeyHandle } from './key-handle';

/** A key a file holds, and the file: its path is the key reference a credential names. */
export interface PuniKeyFile {
  readonly signer: PuniKeyHandle;
  readonly reference: string;
}

export interface PuniKeyFiles {
  /** Makes the key where the file is missing. */
  openKey(path: string): Promise<PuniKeyFile>;
}

/** All a credential file holds: never a person token, a refresh token or the private key. */
export interface PuniAgentCredential {
  readonly token: string;
  readonly key: string;
}

export interface PuniCredentialFiles {
  defaultDirectory(): string;
  writeCredential(path: string, credential: PuniAgentCredential): Promise<void>;
  /** Undefined where no file is. */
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
  readonly expiresInSeconds: number;
  readonly scope?: string | undefined;
}

/** An OAuth error answer, as `error` and `error_description` carry it. */
export interface PuniOAuthRefusal {
  readonly error: string;
  readonly description: string;
}

export type PuniAuthAnswer<Value> =
  | { readonly value: Value }
  | { readonly refusal: PuniOAuthRefusal }
  | { readonly unanswered: string };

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
