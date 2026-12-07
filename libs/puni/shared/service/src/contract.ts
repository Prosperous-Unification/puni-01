import type { PuniSecretProvider } from '@puni-monorepo/shared-ports';
import type { PuniServiceCallEnv } from './env';

export type {
  PuniResolvedSecret,
  PuniSecretLease,
  PuniSecretProvider,
  PuniSecretRef,
} from '@puni-monorepo/shared-ports';

/**
 * The secrets of one call: `get` resolves the secret its env declares under `name`, and `release`
 * revokes every lease the call was issued. The call's container releases them when it closes.
 */
export interface PuniServiceCallSecrets {
  get(name: string): Promise<string>;
  release(): Promise<void>;
}

/** What the service module needs: the call's env, and the host's secret providers. */
export interface PuniServiceRequirements {
  readonly serviceEnv: PuniServiceCallEnv;
  readonly secretProviders: readonly PuniSecretProvider[];
}

/** What the service module offers: {@link PuniServiceCallSecrets}, one per call. */
export interface PuniServiceExports {
  readonly serviceSecrets: PuniServiceCallSecrets;
}
