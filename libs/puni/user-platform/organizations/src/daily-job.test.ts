import { expect, test } from 'bun:test';
import { rejects } from 'node:assert/strict';
import type { PuniDomainClaim } from '@puni-monorepo/user-platform-ports';

const now = new Date('2026-12-15T00:00:00Z');
const daysAgo = (days: number) => new Date(now.getTime() - days * 86_400_000);

function createPorts(claims: PuniDomainClaim[], failing: ReadonlySet<string> = new Set()) {
  const failures: string[] = [];
  const unmarked: string[] = [];
  const replace = (claim: PuniDomainClaim) => {
    claims.splice(
      claims.findIndex(
        (one) => one.organization === claim.organization && one.domain === claim.domain,
      ),
      1,
      claim,
    );
    return Promise.resolve();
  };
  return {
    failures,
    unmarked,
    clock: { now: () => now },
    ids: { unique: () => 'id' },
    transactionRunner: { run: <T>(work: (transaction: unknown) => Promise<T>) => work(undefined) },
    locks: { lock: () => Promise.resolve() },
    dnsResolver: {
      txt: (name: string) => {
        if ([...failing].some((domain) => name.endsWith(domain))) {
          return Promise.reject(new Error('SERVFAIL'));
        }
        const found = claims.find(
          ({ domain }) => name === `_puni-challenge.${domain}` && domain.startsWith('kept'),
        );
        return Promise.resolve(
          found
            ? { outcome: 'found' as const, records: [found.challenge] }
            : { outcome: 'missing' as const },
        );
      },
    },
    memberships: { byKey: () => Promise.resolve(undefined) },
    organizations: { addActivity: () => Promise.resolve() },
    domainClaims: {
      add: () => Promise.resolve(),
      byKey: ({ organization, domain }: { organization: string; domain: string }) =>
        Promise.resolve(
          claims.find((one) => one.organization === organization && one.domain === domain),
        ),
      verifiedClaimOf: () => Promise.resolve(undefined),
      verifiedClaims: () => Promise.resolve(claims.filter(({ state }) => state === 'verified')),
      replace,
    },
    ssoConnections: {
      idsOfOrganization: () => Promise.resolve([]),
      lock: () => Promise.resolve(),
      markDomainVerifiedAt: () => Promise.resolve(),
      markDomainUnverifiedAt: ({ domain }: { domain: string }) => {
        unmarked.push(domain);
        return Promise.resolve();
      },
    },
    logFailure: (what: string) => {
      failures.push(what);
    },
  };
}

const claimOf = (domain: string, missingSince?: Date): PuniDomainClaim => ({
  organization: 'first',
  domain,
  challenge: `puni-domain-verification=${domain}`,
  state: 'verified',
  missingSince,
});

test('[p10] the daily job lapses a record missing for 7 days, starts the clock of one just missed, and keeps one found', async () => {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { checkVerifiedDomains } = await import('./index');
  const claims = [
    claimOf('kept.example', daysAgo(2)),
    claimOf('gone.example', daysAgo(7)),
    claimOf('new.example'),
  ];
  const ports = createPorts(claims);
  expect(await checkVerifiedDomains(ports)).toEqual({
    found: 1,
    missing: 1,
    lapsed: 1,
    changed: 0,
  });
  expect(claims.map(({ domain, state, missingSince }) => [domain, state, missingSince])).toEqual([
    ['kept.example', 'verified', undefined],
    ['gone.example', 'lapsed', undefined],
    ['new.example', 'verified', now],
  ]);
  expect(ports.unmarked).toEqual(['gone.example']);
});

test('[p10] a lookup that fails starts no clock: the others are checked and the job fails naming it', async () => {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { checkVerifiedDomains } = await import('./index');
  const claims = [claimOf('broken.example', daysAgo(8)), claimOf('gone.example', daysAgo(8))];
  const ports = createPorts(claims, new Set(['broken.example']));
  await rejects(checkVerifiedDomains(ports), {
    message:
      'the daily check could not check the verified domains broken.example; the others were checked',
  });
  expect(claims.map(({ state }) => state)).toEqual(['verified', 'lapsed']);
  expect(ports.failures).toEqual(['the verified domain broken.example cannot be checked']);
});
