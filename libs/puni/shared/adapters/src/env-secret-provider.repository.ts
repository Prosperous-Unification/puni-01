import type {
  PuniResolvedSecret,
  PuniSecretProvider,
  PuniSecretRef,
} from '@puni-monorepo/shared-ports';
import { PuniEnvSecretMissing, PuniEnvSecretRefRefused } from './failures';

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

export function createHostSecretProviders(): readonly PuniSecretProvider[] {
  return [createEnvSecretProvider()];
}
