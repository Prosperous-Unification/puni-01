import type {
  PuniServiceCallSecrets,
  PuniSecretLease,
  PuniSecretProvider,
  PuniServiceRequirements,
} from './contract';
import {
  PuniSecretNotDeclared,
  PuniSecretProviderUnknown,
  PuniSecretLeasesUnreleased,
} from './failures';
import { causeList } from '@puni-monorepo/shared-failures';

/** Keeps no value: each `get` asks the provider again; `release` tries every lease, throws every failure. */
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
        throw new PuniSecretLeasesUnreleased({
          details: { unreleased: failures.length, held: held.length },
          cause: causeList(failures.map(({ reason }) => reason)),
        });
      }
    },
  };
}
