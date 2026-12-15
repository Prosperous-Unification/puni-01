import type { PuniDomainClaimRepository } from '@puni-monorepo/user-platform-ports';
import { type PuniDomainPorts, type PuniRecheckOutcome, recheckDomain } from './domains';
import { PuniDomainChecksFailed } from './failures';

export interface PuniDailyJobPorts extends PuniDomainPorts {
  readonly domainClaims: PuniDomainPorts['domainClaims'] &
    Pick<PuniDomainClaimRepository, 'verifiedClaims'>;
  readonly logFailure: (what: string, cause: unknown) => void;
}

/** A failed lookup starts no lapse clock; the rest are checked, then the job fails naming it. */
export async function checkVerifiedDomains(
  ports: PuniDailyJobPorts,
): Promise<Readonly<Record<PuniRecheckOutcome, number>>> {
  const counts = { found: 0, missing: 0, lapsed: 0, changed: 0 };
  const failed: string[] = [];
  for (const claim of await ports.domainClaims.verifiedClaims()) {
    try {
      counts[await recheckDomain(ports, claim)] += 1;
    } catch (cause) {
      ports.logFailure(`the verified domain ${claim.domain} cannot be checked`, cause);
      failed.push(claim.domain);
    }
  }
  if (failed.length > 0) throw new PuniDomainChecksFailed({ details: { domains: failed } });
  return counts;
}
