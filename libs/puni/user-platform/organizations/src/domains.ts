import type {
  PuniDomainClaimBody,
  PuniNamedErrorBody,
} from '@puni-monorepo/user-platform-contracts';
import {
  challengeRecordNameOf,
  isChallengeFound,
  isLapseDue,
  mayManageDomains,
  txtStringBytes,
} from '@puni-monorepo/user-platform-domain';
import type {
  PuniDnsResolver,
  PuniDomainClaim,
  PuniDomainClaimKey,
  PuniDomainClaimRepository,
  PuniIds,
  PuniLockPort,
  PuniMembershipRepository,
  PuniSsoConnectionRepository,
  PuniTransactionRunner,
} from '@puni-monorepo/user-platform-ports';
import { type PuniActivityLogPorts, recordActivity } from './activity-log';
import { PuniChallengeTooLong, PuniDomainUnsettled } from './failures';

export interface PuniDomainPorts extends PuniActivityLogPorts {
  readonly transactionRunner: PuniTransactionRunner;
  readonly locks: PuniLockPort;
  readonly ids: PuniIds;
  readonly dnsResolver: Pick<PuniDnsResolver, 'txt'>;
  readonly memberships: Pick<PuniMembershipRepository, 'byKey'>;
  readonly domainClaims: Pick<
    PuniDomainClaimRepository,
    'add' | 'byKey' | 'replace' | 'verifiedClaimOf'
  >;
  readonly ssoConnections: Pick<
    PuniSsoConnectionRepository,
    'idsOfOrganization' | 'lock' | 'markDomainUnverifiedAt' | 'markDomainVerifiedAt'
  >;
}

export interface PuniDomainRequest extends PuniDomainClaimKey {
  readonly person: string;
  readonly session?: string | undefined;
}

type PuniDomainAnswer =
  { readonly claim: PuniDomainClaimBody } | { readonly refusal: PuniNamedErrorBody };

export type PuniRecheckOutcome = 'found' | 'missing' | 'lapsed' | 'changed';

type PuniRefusalName =
  'not-permitted' | 'domain-not-claimed' | 'challenge-not-found' | 'domain-held';

const refusals: Readonly<Record<PuniRefusalName, string>> = {
  'not-permitted': 'only an owner or admin of the organization manages its domains',
  'domain-not-claimed': 'the organization has not claimed this domain: claim it first',
  'challenge-not-found': 'no TXT record holds the challenge yet',
  'domain-held':
    'another organization holds this domain verified; its record is being checked again, and the domain lapses once that record has been missing for 7 days',
};

function refuse(name: PuniRefusalName, more = ''): { readonly refusal: PuniNamedErrorBody } {
  return { refusal: { error: name, error_description: `${refusals[name]}${more}` } };
}

const attempts = 3;

function bodyOf({ domain, state, challenge, missingSince }: PuniDomainClaim): PuniDomainClaimBody {
  const recordName = challengeRecordNameOf(domain);
  return { domain, state, challenge, recordName, missingSince: missingSince?.toISOString() };
}

function challengeOf(ids: PuniIds): string {
  const challenge = `puni-domain-verification=${ids.unique()}`;
  const bytes = new TextEncoder().encode(challenge).length;
  if (bytes > txtStringBytes) throw new PuniChallengeTooLong({ details: { bytes } });
  return challenge;
}

function isSameClaim(claim: PuniDomainClaim, seen: PuniDomainClaim): boolean {
  return (
    claim.challenge === seen.challenge &&
    claim.state === seen.state &&
    claim.missingSince?.getTime() === seen.missingSince?.getTime()
  );
}

async function isPublished({ dnsResolver }: PuniDomainPorts, claim: PuniDomainClaim) {
  const answer = await dnsResolver.txt(challengeRecordNameOf(claim.domain));
  return answer.outcome === 'found' && isChallengeFound(answer.records, claim.challenge);
}

async function mayManage({ memberships }: PuniDomainPorts, request: PuniDomainRequest) {
  const { organization, person } = request;
  return mayManageDomains((await memberships.byKey({ organization, person }))?.role);
}

const moreToLock = Symbol('more to lock');

async function underDomainLocks<Written>(
  ports: PuniDomainPorts,
  key: PuniDomainClaimKey,
  write: (claim: PuniDomainClaim | undefined) => Promise<Written>,
): Promise<Written> {
  const { ssoConnections, locks } = ports;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const connections = await ssoConnections.idsOfOrganization(key.organization);
    const answer = await ports.transactionRunner.run(async () => {
      for (const id of connections) await ssoConnections.lock(id);
      await locks.lock(`organization:${key.organization}`);
      await locks.lock(`domain:${key.domain}`);
      const now = await ssoConnections.idsOfOrganization(key.organization);
      if (now.some((id) => !connections.includes(id))) return moreToLock;
      return { written: await write(await ports.domainClaims.byKey(key)) };
    });
    if (answer !== moreToLock) return answer.written;
  }
  throw new PuniDomainUnsettled({ details: { ...key, attempts } });
}

export function claimDomain(
  ports: PuniDomainPorts,
  request: PuniDomainRequest,
): Promise<PuniDomainAnswer> {
  const { organization, domain, person, session } = request;
  return ports.transactionRunner.run(async () => {
    await ports.locks.lock(`organization:${organization}`);
    await ports.locks.lock(`domain:${domain}`);
    if (!(await mayManage(ports, request))) return refuse('not-permitted');
    const found = await ports.domainClaims.byKey({ organization, domain });
    if (found !== undefined) return { claim: bodyOf(found) };
    const claim = {
      organization,
      domain,
      challenge: challengeOf(ports.ids),
      state: 'pending',
    } as const;
    await ports.domainClaims.add(claim);
    const actor = { kind: 'person', id: person } as const;
    const target = `domain:${domain}`;
    await recordActivity(ports, {
      organization,
      actor,
      session,
      action: 'domain.claim',
      target,
      summary: 'claimed',
    });
    return { claim: bodyOf(claim) };
  });
}

/** Under the locks of `verifyDomain`; a record missing for 7 days lapses the domain. */
export async function recheckDomain(
  ports: PuniDomainPorts,
  seen: PuniDomainClaim,
): Promise<PuniRecheckOutcome> {
  const found = await isPublished(ports, seen);
  const { organization, domain } = seen;
  return underDomainLocks(ports, { organization, domain }, async (claim) => {
    if (claim?.state !== 'verified' || !isSameClaim(claim, seen)) return 'changed';
    if (found) {
      if (claim.missingSince !== undefined) {
        await ports.domainClaims.replace({ ...claim, missingSince: undefined });
      }
      return 'found';
    }
    const now = ports.clock.now();
    const missingSince = claim.missingSince ?? now;
    if (!isLapseDue({ missingSince, now })) {
      if (claim.missingSince === undefined) {
        await ports.domainClaims.replace({ ...claim, missingSince });
      }
      return 'missing';
    }
    await ports.domainClaims.replace({ ...claim, state: 'lapsed', missingSince: undefined });
    await ports.ssoConnections.markDomainUnverifiedAt({ organization, domain });
    const target = `domain:${domain}`;
    const summary = 'lapsed: its TXT record was missing for 7 days';
    await recordActivity(ports, {
      organization,
      actor: { kind: 'system' },
      action: 'domain.lapse',
      target,
      summary,
    });
    return 'lapsed';
  });
}

type PuniProofOutcome = PuniDomainAnswer | { readonly held: PuniDomainClaim } | 'changed';

function proveHeld(
  ports: PuniDomainPorts,
  request: PuniDomainRequest,
  seen: PuniDomainClaim,
): Promise<PuniProofOutcome> {
  const { organization, domain, person, session } = request;
  return underDomainLocks(ports, { organization, domain }, async (claim) => {
    if (!(await mayManage(ports, request))) return refuse('not-permitted');
    if (claim === undefined) return refuse('domain-not-claimed');
    if (!isSameClaim(claim, seen)) return 'changed';
    const holder = await ports.domainClaims.verifiedClaimOf(domain);
    if (holder !== undefined && holder.organization !== organization) return { held: holder };
    const verified = { ...claim, state: 'verified', missingSince: undefined } as const;
    await ports.domainClaims.replace(verified);
    await ports.ssoConnections.markDomainVerifiedAt({ organization, domain });
    if (claim.state !== 'verified') {
      const actor = { kind: 'person', id: person } as const;
      const target = `domain:${domain}`;
      await recordActivity(ports, {
        organization,
        actor,
        session,
        action: 'domain.verify',
        target,
        summary: 'verified by its DNS TXT record',
      });
    }
    return { claim: bodyOf(verified) };
  });
}

/**
 * For an owner or admin whatever they signed in with; no identity provider's claim proves a domain.
 * DNS is asked outside the transaction; under the connection rows (domainVerified is written there),
 * organization:<id> and domain:<name> the claim, connections and holder are read again, and a change
 * begins again. Another organization's hold is refused as `domain-held` and re-checked apart.
 */
export async function verifyDomain(
  ports: PuniDomainPorts,
  request: PuniDomainRequest,
): Promise<PuniDomainAnswer> {
  const { organization, domain } = request;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    if (!(await mayManage(ports, request))) return refuse('not-permitted');
    const seen = await ports.domainClaims.byKey({ organization, domain });
    if (seen === undefined) return refuse('domain-not-claimed');
    if (!(await isPublished(ports, seen))) {
      return refuse('challenge-not-found', ` at ${challengeRecordNameOf(domain)}`);
    }
    const outcome = await proveHeld(ports, request, seen);
    if (outcome === 'changed') continue;
    if (!('held' in outcome)) return outcome;
    await recheckDomain(ports, outcome.held);
    return refuse('domain-held');
  }
  throw new PuniDomainUnsettled({ details: { organization, domain, attempts } });
}
