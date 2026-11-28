import type { ResolvedSecret, SecretProvider, SecretRef } from '@puni-monorepo/shared-ports';
import { EnvSecretMissing, EnvSecretRefRefused } from './failures';

/**
 * The {@link SecretProvider} named `env`: a reference's `path` is the name of a variable of
 * `environment`, by default this process's. A variable that is unset or empty is
 * {@link EnvSecretMissing}; a reference with a `field` or `version` is {@link EnvSecretRefRefused}.
 * It issues no leases.
 */
export function createEnvSecretProvider(
  environment: Readonly<Record<string, string | undefined>> = process.env,
): SecretProvider {
  return {
    name: 'env',
    resolve(ref: SecretRef): Promise<ResolvedSecret> {
      if (ref.field !== undefined || ref.version !== undefined) {
        return Promise.reject(new EnvSecretRefRefused({ details: { variable: ref.path } }));
      }
      const value = environment[ref.path];
      if (value === undefined || value === '') {
        return Promise.reject(new EnvSecretMissing({ details: { variable: ref.path } }));
      }
      return Promise.resolve({ value });
    },
  };
}

/** The secret providers of this machine, in the order a host installs them: `env`. */
export function createHostSecretProviders(): readonly SecretProvider[] {
  return [createEnvSecretProvider()];
}
