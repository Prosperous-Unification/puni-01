import type { CallSecrets, SecretLease, SecretProvider, ServiceRequirements } from './contract';
import { SecretNotDeclared, SecretProviderUnknown } from './failures';

/**
 * The {@link CallSecrets} of the call whose env is `serviceEnv`, resolved through
 * `secretProviders` by the provider each reference names. A name the env does not declare is
 * {@link SecretNotDeclared}; a provider the host does not install is {@link SecretProviderUnknown};
 * a provider's own failure propagates. A value is never kept: each `get` asks the provider again.
 * Every lease issued is held until `release` revokes it, each through the provider that issued it.
 */
export function createCallSecrets({
  serviceEnv,
  secretProviders,
}: ServiceRequirements): CallSecrets {
  const leases: { readonly provider: SecretProvider; readonly lease: SecretLease }[] = [];
  return {
    async get(name) {
      const ref = serviceEnv.secrets[name];
      if (ref === undefined) throw new SecretNotDeclared({ details: { name } });
      const provider = secretProviders.find((candidate) => candidate.name === ref.provider);
      if (provider === undefined) {
        throw new SecretProviderUnknown({
          details: {
            name,
            provider: ref.provider,
            installed: secretProviders.map((candidate) => candidate.name).join(', ') || 'none',
          },
        });
      }
      const { value, lease } = await provider.resolve(ref);
      if (lease !== undefined) leases.push({ provider, lease });
      return value;
    },
    async release() {
      const held = leases.splice(0);
      await Promise.all(
        held.map(({ provider, lease }) =>
          provider.release === undefined ? Promise.resolve() : provider.release(lease),
        ),
      );
    },
  };
}
