import type { PuniSecretProvider } from '@puni-monorepo/shared-ports';
import type { PuniServiceCallEnv } from './env';

export type {
  PuniSecretLease,
  PuniSecretProvider,
  PuniSecretRef,
} from '@puni-monorepo/shared-ports';

export interface PuniServiceCallSecrets {
  get(name: string): Promise<string>;
  release(): Promise<void>;
}

export interface PuniServiceRequirements {
  readonly serviceEnv: PuniServiceCallEnv;
  readonly secretProviders: readonly PuniSecretProvider[];
}
