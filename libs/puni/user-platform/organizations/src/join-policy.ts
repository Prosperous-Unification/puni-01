import type {
  PuniJoinPolicyBody,
  PuniJoinPolicyRequest,
  PuniJoinRequestBody,
  PuniNamedErrorBody,
} from '@puni-monorepo/user-platform-contracts';
import {
  emailDomainOf,
  mayDecideJoinRequests,
  mayManageDomains,
} from '@puni-monorepo/user-platform-domain';
import type {
  PuniDomainClaimKey,
  PuniDomainClaimRepository,
  PuniIds,
  PuniJoinPolicyRepository,
  PuniJoinRequest,
  PuniJoinRequestRepository,
  PuniLockPort,
  PuniMembership,
  PuniMembershipRepository,
  PuniPersonRepository,
  PuniTransactionRunner,
} from '@puni-monorepo/user-platform-ports';
import { type PuniActivityLogPorts, recordActivity } from './activity-log';
import { joinOrganization, type PuniJoinPorts } from './membership';

export interface PuniJoinPolicyPorts extends PuniJoinPorts {
  readonly ids: PuniIds;
  readonly people: Pick<PuniPersonRepository, 'byId'>;
  readonly domainClaims: Pick<PuniDomainClaimRepository, 'byKey' | 'verifiedClaimOf'>;
  readonly joinPolicies: PuniJoinPolicyRepository;
  readonly joinRequests: PuniJoinRequestRepository;
}

interface PuniActor {
  readonly person: string;
  readonly session?: string | undefined;
}

type PuniRefusalName =
  | 'not-permitted'
  | 'domain-not-verified'
  | 'email-not-verified'
  | 'already-a-member'
  | 'join-request-not-allowed'
  | 'join-request-not-found'
  | 'join-request-decided';

const refusals: Readonly<Record<PuniRefusalName, string>> = {
  'not-permitted': 'your role in the organization does not permit this',
  'domain-not-verified': 'the organization has not verified this domain: verify it first',
  'email-not-verified': 'verify your email address first',
  'already-a-member': 'you are a member of the organization already',
  'join-request-not-allowed':
    'the organization takes no requests to join from the domain of your email address',
  'join-request-not-found': 'the organization has no request to join of this id',
  'join-request-decided': 'the request to join was approved or refused already',
};

type PuniRefusal = { readonly refusal: PuniNamedErrorBody };

function refuse(name: PuniRefusalName): PuniRefusal {
  return { refusal: { error: name, error_description: refusals[name] } };
}

const bodyOf = ({ id, organization, person, state }: PuniJoinRequest): PuniJoinRequestBody => ({
  id,
  organization,
  person,
  state,
});

async function roleOf(
  { memberships }: Pick<PuniPolicyChangePorts, 'memberships'>,
  organization: string,
  person: string,
) {
  return (await memberships.byKey({ organization, person }))?.role;
}

export interface PuniPolicyChangePorts extends PuniActivityLogPorts {
  readonly transactionRunner: PuniTransactionRunner;
  readonly locks: PuniLockPort;
  readonly memberships: Pick<PuniMembershipRepository, 'byKey'>;
  readonly domainClaims: Pick<PuniDomainClaimRepository, 'byKey'>;
  readonly joinPolicies: Pick<PuniJoinPolicyRepository, 'set'>;
}

export function setJoinPolicy(
  ports: PuniPolicyChangePorts,
  {
    organization,
    domain,
    person,
    session,
    rule,
  }: PuniDomainClaimKey & PuniActor & { readonly rule: PuniJoinPolicyRequest },
): Promise<{ readonly policy: PuniJoinPolicyBody } | PuniRefusal> {
  return ports.transactionRunner.run(async () => {
    await ports.locks.lock(`organization:${organization}`);
    if (!mayManageDomains(await roleOf(ports, organization, person))) {
      return refuse('not-permitted');
    }
    const claim = await ports.domainClaims.byKey({ organization, domain });
    if (claim?.state !== 'verified') return refuse('domain-not-verified');
    await ports.joinPolicies.set({ organization, domain, ...rule });
    const role = rule.mode === 'automatic' ? ` with the role ${rule.defaultRole}` : '';
    await recordActivity(ports, {
      organization,
      actor: { kind: 'person', id: person },
      session,
      action: 'join-policy.set',
      target: `domain:${domain}`,
      summary: `set the join policy to ${rule.mode}${role}`,
    });
    return { policy: { domain, ...rule } };
  });
}

export async function domainHolderOf(
  { domainClaims }: Pick<PuniJoinPolicyPorts, 'domainClaims'>,
  address: string,
): Promise<string | undefined> {
  const domain = emailDomainOf(address);
  return domain && (await domainClaims.verifiedClaimOf(domain))?.organization;
}

/**
 * Joins the person, whose address is verified, to `organization` with its default role where it
 * holds their domain verified and its policy there is automatic. Called where an account is made or
 * first proven, never at a sign-in by an identity already linked. Reads under organization:<id>,
 * which a change of policy takes too; a caller holding later locks takes it first.
 */
export function applyJoinPolicy(
  ports: PuniJoinPolicyPorts,
  { person, organization }: { readonly person: string; readonly organization: string },
): Promise<PuniMembership | undefined> {
  return ports.transactionRunner.run(async () => {
    await ports.locks.lock(`organization:${organization}`);
    const found = await ports.people.byId(person);
    const domain = found?.emailVerified === true ? emailDomainOf(found.email) : undefined;
    if (domain === undefined) return undefined;
    const claim = await ports.domainClaims.verifiedClaimOf(domain);
    if (claim?.organization !== organization) return undefined;
    const policy = await ports.joinPolicies.byKey({ organization, domain });
    if (policy?.mode !== 'automatic') return undefined;
    const by = { kind: 'system' } as const;
    const role = policy.defaultRole;
    const joined = await joinOrganization(ports, { kind: 'join', organization, person, role, by });
    return 'refusal' in joined ? undefined : joined.membership;
  });
}

export function requestToJoin(
  ports: PuniJoinPolicyPorts,
  { organization, person, session }: PuniActor & { readonly organization: string },
): Promise<{ readonly request: PuniJoinRequestBody } | PuniRefusal> {
  return ports.transactionRunner.run(async () => {
    await ports.locks.lock(`organization:${organization}`);
    const found = await ports.people.byId(person);
    if (found?.emailVerified !== true) return refuse('email-not-verified');
    const domain = emailDomainOf(found.email) ?? '';
    const claim = await ports.domainClaims.verifiedClaimOf(domain);
    const policy = await ports.joinPolicies.byKey({ organization, domain });
    if (claim?.organization !== organization || policy?.mode !== 'request-to-join') {
      return refuse('join-request-not-allowed');
    }
    if ((await roleOf(ports, organization, person)) !== undefined) {
      return refuse('already-a-member');
    }
    const open = await ports.joinRequests.openOf({ organization, person });
    if (open !== undefined) return { request: bodyOf(open) };
    const request = { id: ports.ids.unique(), organization, person, state: 'open' } as const;
    await ports.joinRequests.add(request);
    await recordActivity(ports, {
      organization,
      actor: { kind: 'person', id: person },
      session,
      action: 'join-request.open',
      target: `join-request:${request.id}`,
      summary: `asked to join from ${domain}`,
    });
    return { request: bodyOf(request) };
  });
}

export async function openJoinRequestsOf(
  ports: PuniJoinPolicyPorts,
  { organization, person }: PuniActor & { readonly organization: string },
): Promise<{ readonly requests: readonly PuniJoinRequestBody[] } | PuniRefusal> {
  if (!mayDecideJoinRequests(await roleOf(ports, organization, person))) {
    return refuse('not-permitted');
  }
  const requests = await ports.joinRequests.openOfOrganization(organization);
  return { requests: requests.map(bodyOf) };
}

/** The lock alone keeps an approval and a refusal at once from both being written. */
export function decideJoinRequest(
  ports: PuniJoinPolicyPorts,
  {
    organization,
    request: id,
    decision,
    person,
    session,
  }: PuniActor & {
    readonly organization: string;
    readonly request: string;
    readonly decision: 'approved' | 'refused';
  },
): Promise<{ readonly request: PuniJoinRequestBody } | PuniRefusal> {
  return ports.transactionRunner.run(async () => {
    await ports.locks.lock(`organization:${organization}`);
    if (!mayDecideJoinRequests(await roleOf(ports, organization, person))) {
      return refuse('not-permitted');
    }
    const found = await ports.joinRequests.byId(id);
    if (found?.organization !== organization) return refuse('join-request-not-found');
    if (found.state !== 'open') return refuse('join-request-decided');
    const decided = { ...found, state: decision, decidedBy: person, decidedAt: ports.clock.now() };
    await ports.joinRequests.decide(decided);
    const actor = { kind: 'person', id: person } as const;
    if (decision === 'approved') {
      const role = 'member';
      await joinOrganization(ports, {
        kind: 'join',
        organization,
        person: found.person,
        role,
        by: actor,
      });
    }
    await recordActivity(ports, {
      organization,
      actor,
      session,
      action: decision === 'approved' ? 'join-request.approve' : 'join-request.refuse',
      target: `join-request:${id}`,
      summary: `${decision} a request to join of member:${found.person}`,
    });
    return { request: bodyOf(decided) };
  });
}
