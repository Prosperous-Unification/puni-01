import type { PuniTarget } from '@puni-monorepo/user-platform-domain';

/** Only the adapter that reads a device-code row makes one, never from a text a request brought. */
export type PuniStoredDeviceCode = string & { readonly puniStoredDeviceCode: true };

export interface PuniDeviceCode {
  readonly storedCode: PuniStoredDeviceCode;
  /** Absent on a code that no OAuth client asked for. */
  readonly client?: string | undefined;
  /** The person who approved it; absent until one has. */
  readonly person?: string | undefined;
  readonly scopes: readonly string[];
  readonly resources: readonly string[];
}

export interface PuniDeviceExtension {
  readonly agent?: string | undefined;
  readonly newAgentName?: string | undefined;
  /** Set by the approval, from the organization its targets name. */
  readonly organization?: string | undefined;
  readonly scopes: readonly string[];
  readonly targets: readonly PuniTarget[];
  readonly lifetimeSeconds: number;
  /** As the device claims it. */
  readonly hostName?: string | undefined;
  readonly dpopJkt?: string | undefined;
  readonly approvingSession?: string | undefined;
}

export interface PuniDeviceExtensionRepository {
  /** `deviceCode` is the code the device plugin answered with; only its hash is stored. */
  add(deviceCode: string, extension: PuniDeviceExtension): Promise<void>;
  ofStoredCode(storedCode: PuniStoredDeviceCode): Promise<PuniDeviceExtension | undefined>;
  recordApproval(
    storedCode: PuniStoredDeviceCode,
    approval: { readonly organization: string; readonly approvingSession: string },
  ): Promise<void>;
}

export type PuniDeviceDecision = 'approved' | 'denied';

/** A device code's row as a person deciding on it sees it, found by the code the device shows. */
export interface PuniDeviceRequestCode {
  readonly id: string;
  readonly storedCode: PuniStoredDeviceCode;
  readonly status: 'pending' | PuniDeviceDecision;
  /** Who claimed or decided it, where anyone has. */
  readonly person?: string | undefined;
  readonly client?: string | undefined;
  readonly scopes: readonly string[];
  readonly expiresAt: Date;
}

export interface PuniDeviceRequestCodeRepository {
  byUserCode(userCode: string): Promise<PuniDeviceRequestCode | undefined>;
  /** By one conditional write that matches only a pending code. */
  decide(decision: {
    readonly id: string;
    readonly person: string;
    readonly status: PuniDeviceDecision;
  }): Promise<'decided' | 'decided-already'>;
}

export interface PuniDpopProofUse {
  readonly keyThumbprint: string;
  /** The proof's `jti`. */
  readonly proofId: string;
  /** Once past, the proof's `iat` is too old for it to be accepted again. */
  readonly expiresAt: Date;
}

export interface PuniDpopProofRepository {
  /** By one insert that does nothing where the key's proof id is stored already. */
  recordUse(use: PuniDpopProofUse): Promise<'first-use' | 'replay'>;
}

interface PuniDeviceCodeRedemption<Prepared> {
  /** The OAuth client the code must be of; only a code of it is spent. */
  readonly client: string;
  /** Before the plugin's polling checks; a refusal thrown here leaves the code as it was. */
  readonly authorize: (code: PuniDeviceCode) => void;
  /** On an approved code, before it is spent; a refusal thrown here leaves it unspent. */
  readonly prepare: (code: PuniDeviceCode) => Promise<Prepared>;
}

type PuniDeviceCodeRedeemed<Prepared> =
  | { readonly redeemed: PuniDeviceCode; readonly prepared: Prepared }
  /** The plugin's own refusal, as `authorization_pending` or `slow_down`. */
  | { readonly refusal: { readonly error: string; readonly error_description: string } };

export interface PuniDeviceCodeRedeemer {
  /** Runs the plugin's polling and its one-time claim, outside a transaction of auth. */
  redeem<Prepared>(
    deviceCode: string,
    redemption: PuniDeviceCodeRedemption<Prepared>,
  ): Promise<PuniDeviceCodeRedeemed<Prepared>>;
}
