import type {
  PuniServiceCallSecrets,
  PuniSecretLease,
  PuniSecretProvider,
  PuniServiceRequirements,
} from './contract';
import { PuniSecretNotDeclared, PuniSecretProviderUnknown } from './failures';

/**
 * The {@link PuniServiceCallSecrets} of the call whose env is `serviceEnv`, resolved through
 * `secretProviders` by the provider each reference names. A name the env does not declare is
 * {@link PuniSecretNotDeclared}; a provider the host does not install is {@link PuniSecretProviderUnknown};
 * a provider's own failure propagates. A value is never kept: each `get` asks the provider again.
 * Every lease issued is held until `release` revokes it, each through the provider that issued it;
 * `release` tries every lease, keeps those whose revoking failed, and throws every failure.
 */
export function createCallSecrets({
  serviceEnv,
  secretProviders,
}: PuniServiceRequirements): PuniServiceCallSecrets {
  const leases: { readonly provider: PuniSecretProvider; readonly lease: PuniSecretLease }[] = [];
  return {
    async get(name) {
      const ref = serviceEnv.secrets[name];
      if (ref === undefined) throw new PuniSecretNotDeclared({ details: { name } });
      const provider = secretProviders.find((candidate) => candidate.name === ref.provider);
      if (provider === undefined) {
        throw new PuniSecretProviderUnknown({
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
      const settled = await Promise.allSettled(
        held.map(({ provider, lease }) => Promise.resolve().then(() => provider.release?.(lease))),
      );
      const failures = settled.flatMap((outcome, index) =>
        outcome.status === 'rejected'
          ? [{ held: held[index], reason: outcome.reason as unknown }]
          : [],
      );
      for (const { held: kept } of failures) if (kept !== undefined) leases.push(kept);
      if (failures.length > 0) {
        throw new AggregateError(
          failures.map(({ reason }) => reason),
          `${String(failures.length)} of ${String(held.length)} secret leases were not released; they are kept for the next release`,
        );
      }
    },
  };
}
