import type { SecretProvider } from '@puni-monorepo/shared-ports';
import type { Env } from './env';

export type {
  ResolvedSecret,
  SecretLease,
  SecretProvider,
  SecretRef,
} from '@puni-monorepo/shared-ports';

/**
 * The secrets of one call: `get` resolves the secret its env declares under `name`, and `release`
 * revokes every lease the call was issued. The call's container releases them when it closes.
 */
export interface CallSecrets {
  get(name: string): Promise<string>;
  release(): Promise<void>;
}

/** What the service module needs: the call's env, and the host's secret providers. */
export interface ServiceRequirements {
  readonly serviceEnv: Env;
  readonly secretProviders: readonly SecretProvider[];
}

/** What the service module offers: {@link CallSecrets}, one per call. */
export interface ServiceExports {
  readonly serviceSecrets: CallSecrets;
}
