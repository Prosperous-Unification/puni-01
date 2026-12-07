import type {
  PuniResolvedSecret,
  PuniSecretProvider,
  PuniSecretRef,
} from '@puni-monorepo/shared-ports';
import { PuniEnvSecretMissing, PuniEnvSecretRefRefused } from './failures';

/**
 * The {@link PuniSecretProvider} named `env`: a reference's `path` is the name of a variable of
 * `environment`, by default this process's. A variable that is unset or empty is
 * {@link PuniEnvSecretMissing}; a reference with a `field` or `version` is {@link PuniEnvSecretRefRefused}.
 * It issues no leases.
 */
export function createEnvSecretProvider(
  environment: Readonly<Record<string, string | undefined>> = process.env,
): PuniSecretProvider {
  return {
    name: 'env',
    resolve(ref: PuniSecretRef): Promise<PuniResolvedSecret> {
      if (ref.field !== undefined || ref.version !== undefined) {
        return Promise.reject(new PuniEnvSecretRefRefused({ details: { variable: ref.path } }));
      }
      const value = environment[ref.path];
      if (value === undefined || value === '') {
        return Promise.reject(new PuniEnvSecretMissing({ details: { variable: ref.path } }));
      }
      return Promise.resolve({ value });
    },
  };
}

/** The secret providers of this machine, in the order a host installs them: `env`. */
export function createHostSecretProviders(): readonly PuniSecretProvider[] {
  return [createEnvSecretProvider()];
}
