import type {
  PuniCredentialFiles,
  PuniDeviceClient,
  PuniDeviceCodeRequest,
  PuniKeyFiles,
} from '@puni-monorepo/shared-auth-client';
import type { PuniCommandBindingTable } from '@puni-monorepo/shared-command';
import type { PuniServiceTable } from '@puni-monorepo/shared-service';

export interface PuniAuthLoginInput {
  readonly authUrl: string;
  readonly client: string;
  readonly resource: string;
  readonly scope: string;
  readonly agent: PuniDeviceCodeRequest['agent'];
  readonly targets: readonly string[];
  readonly lifetimeSeconds?: number | undefined;
  readonly hostName?: string | undefined;
  /**
   * Where the key and the credential are kept, taken from the working directory where relative;
   * the credential files' default where unnamed.
   */
  readonly directory?: string | undefined;
}

export interface PuniAuthLoginRequest extends PuniAuthLoginInput {
  readonly kind: 'dash auth login';
}

export interface PuniAuthLogin {
  readonly resource: string;
  readonly credentialPath: string;
  /** Undefined where auth named no lifetime for the token. */
  readonly expiresInSeconds?: number | undefined;
}

export interface PuniAuthCallInput {
  readonly tool: string;
  /** A JSON object, as the tool takes its arguments. */
  readonly arguments?: string | undefined;
  /** As {@link PuniAuthLoginInput.directory}. */
  readonly directory?: string | undefined;
}

export interface PuniAuthCallRequest extends PuniAuthCallInput {
  readonly kind: 'dash auth call';
}

export interface PuniAuthCall {
  readonly resource: string;
  readonly texts: readonly string[];
}

export interface PuniDashAuthCommandSignatures {
  readonly 'dash auth login': {
    readonly request: PuniAuthLoginRequest;
    readonly input: PuniAuthLoginInput;
    readonly output: PuniAuthLogin;
  };
  readonly 'dash auth call': {
    readonly request: PuniAuthCallRequest;
    readonly input: PuniAuthCallInput;
    readonly output: PuniAuthCall;
  };
}

export type PuniDashAuthCommandBindings = PuniCommandBindingTable<PuniDashAuthCommandSignatures>;

export interface PuniDashAuthExports {
  readonly dashAuthServices: PuniServiceTable<PuniDashAuthCommandSignatures>;
}

/** Tells the person, while the command waits, where to approve the device request. */
export interface PuniAuthPrompt {
  show(text: string): void;
}

export interface PuniAuthWaits {
  waitSeconds(seconds: number): Promise<void>;
}

export interface PuniDashAuthRequirements {
  readonly authDeviceClient: PuniDeviceClient;
  readonly authKeyFiles: PuniKeyFiles;
  readonly authCredentialFiles: PuniCredentialFiles;
  readonly authPrompt: PuniAuthPrompt;
  readonly authWaits: PuniAuthWaits;
}
