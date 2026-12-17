import {
  organizationTopicOf,
  type PuniNamedErrorBody,
  personTopicOf,
} from '@puni-monorepo/user-platform-contracts';
import {
  mayReadEveryDelegation,
  mayRevokeEveryDelegation,
  type PuniGrant,
  type PuniGrantId,
  type PuniTarget,
} from '@puni-monorepo/user-platform-domain';
import type {
  PuniAgentRepository,
  PuniClock,
  PuniEndedDelegationRepository,
  PuniEventFeed,
  PuniGrantRepository,
  PuniGrantUseRepository,
  PuniMembershipRepository,
  PuniOrganizationGrantRepository,
  PuniOrganizationRepository,
  PuniTransactionRunner,
} from '@puni-monorepo/user-platform-ports';
import { PuniDelegationIncomplete, PuniDelegationsNotEnded, PuniTopicUnnamed } from './failures';
import { lockTreeOf, type PuniTreeRevocationPorts, revokeGrantTree } from './refresh-families';

export interface PuniDelegationReadingPorts {
  readonly grants: Pick<PuniGrantRepository, 'activeOfPerson' | 'ancestorsOf'> &
    Pick<PuniOrganizationGrantRepository, 'activeOfOrganization'> &
    Pick<PuniGrantUseRepository, 'useOf'>;
  readonly agents: Pick<PuniAgentRepository, 'byId'>;
  readonly memberships: Pick<PuniMembershipRepository, 'byKey'>;
}

export interface PuniDelegationView {
  readonly id: PuniGrantId;
  readonly organization: string;
  readonly person: string;
  readonly agent: { readonly id: string; readonly name: string };
  readonly client: string;
  readonly scopes: readonly string[];
  readonly targets: readonly PuniTarget[];
  readonly createdAt: Date;
  readonly expiresAt: Date;
  /** From the delegation's parent to the root. */
  readonly chain: readonly PuniGrantId[];
}

type PuniOrRefusal<Answer> = Answer | { readonly refusal: PuniNamedErrorBody };

const delegationNotFound: PuniNamedErrorBody = {
  error: 'delegation-not-found',
  error_description:
    'no live delegation of yours, or of an organization you administer, has the id',
};

async function viewOf(
  ports: PuniDelegationReadingPorts,
  grant: PuniGrant,
): Promise<PuniDelegationView> {
  const missing = (what: string) =>
    new PuniDelegationIncomplete({ details: { grant: grant.id, missing: what } });
  const agent = grant.agent === undefined ? undefined : await ports.agents.byId(grant.agent);
  if (agent === undefined) throw missing('agent');
  if (grant.client === undefined) throw missing('client');
  const use = await ports.grants.useOf(grant.id);
  if (use === undefined) throw missing('stored row');
  const chain = (await ports.grants.ancestorsOf(grant.id)).map(({ id }) => id);
  const { id, organization, person, client, scopes, targets, expiresAt } = grant;
  const { name } = agent;
  const createdAt = use.madeAt;
  return {
    id,
    organization,
    person,
    agent: { id: agent.id, name },
    client,
    scopes,
    targets,
    createdAt,
    expiresAt,
    chain,
  };
}

async function viewsOf(
  ports: PuniDelegationReadingPorts,
  grants: readonly PuniGrant[],
): Promise<readonly PuniDelegationView[]> {
  const views: PuniDelegationView[] = [];
  for (const grant of grants) {
    if (grant.kind === 'delegation') views.push(await viewOf(ports, grant));
  }
  return views;
}

/** Each live delegation the person authorized, in every organization, their sub-agents' too. */
export async function delegationsOfPerson(
  ports: PuniDelegationReadingPorts,
  { person }: { readonly person: string },
): Promise<readonly PuniDelegationView[]> {
  return viewsOf(ports, await ports.grants.activeOfPerson(person));
}

/** Each live delegation of the organization, to an owner or admin; nobody else reads them all. */
export async function delegationsOfOrganization(
  ports: PuniDelegationReadingPorts,
  { organization, person }: { readonly organization: string; readonly person: string },
): Promise<PuniOrRefusal<{ readonly delegations: readonly PuniDelegationView[] }>> {
  const role = (await ports.memberships.byKey({ organization, person }))?.role;
  if (!mayReadEveryDelegation(role)) {
    const reason =
      'only an owner or admin reads every delegation of the organization; read your own at /delegations';
    return { refusal: { error: 'not-permitted', error_description: reason } };
  }
  const grants = await ports.grants.activeOfOrganization(organization);
  return { delegations: await viewsOf(ports, grants) };
}

export interface PuniDelegationRevocationPorts extends PuniTreeRevocationPorts {
  readonly transactionRunner: PuniTransactionRunner;
  readonly clock: PuniClock;
  readonly grants: PuniTreeRevocationPorts['grants'] & Pick<PuniGrantRepository, 'byId'>;
  readonly memberships: Pick<PuniMembershipRepository, 'byKey'>;
  readonly organizations: Pick<PuniOrganizationRepository, 'addActivity'>;
  readonly eventFeed: Pick<PuniEventFeed, 'append'>;
}

function topicsOf({ organization, person }: PuniGrant) {
  const topics = [
    organizationTopicOf(organization, 'delegations'),
    personTopicOf(person, 'delegations'),
  ];
  return topics.map(({ value, problem }) => {
    if (value === undefined) throw new PuniTopicUnnamed({ details: { problem } });
    return value;
  });
}

/**
 * Revokes a delegation of the organization, with every descendant and the families of them all,
 * and deletes their consent rows, as the person who authorized it or an owner or admin there
 * asks; logs it and appends a grant-revoked event, all in one transaction. It takes
 * organization:<id> of the grant, under which a member's role changes, then grant-tree:<id of the
 * root grant>, under which a child is made and a refresh rotates, before it reads the grant again
 * and its descendants; the event is appended after both. One revoked already revokes nothing.
 */
export function revokeDelegation(
  ports: PuniDelegationRevocationPorts,
  asked: {
    readonly organization: string;
    readonly grant: PuniGrantId;
    readonly person: string;
    readonly session: string;
  },
): Promise<PuniOrRefusal<{ readonly revoked: readonly PuniGrantId[] }>> {
  const { organization, person, session } = asked;
  return ports.transactionRunner.run(async () => {
    const found = await ports.grants.byId(asked.grant);
    if (found?.kind !== 'delegation' || found.organization !== organization) {
      return { refusal: delegationNotFound };
    }
    await lockTreeOf(ports, found);
    const grant = await ports.grants.byId(found.id);
    const role = (await ports.memberships.byKey({ organization, person }))?.role;
    const isOwn = grant?.person === person && role !== undefined;
    if (grant === undefined || !(isOwn || mayRevokeEveryDelegation(role))) {
      return { refusal: delegationNotFound };
    }
    if (grant.state !== 'active') return { revoked: [] };
    const revoked = await revokeGrantTree(ports, grant);
    const others = revoked.length - 1;
    await ports.organizations.addActivity({
      organization,
      actor: { kind: 'person', id: person },
      session,
      action: 'delegation.revoke',
      target: `grant:${grant.id}`,
      summary: `revoked the delegation of ${grant.person} to the agent ${grant.agent ?? ''} and ${String(others)} below it`,
      at: ports.clock.now(),
    });
    for (const topic of topicsOf(grant)) {
      await ports.eventFeed.append({ topic, kind: 'grant-revoked', payload: { grants: revoked } });
    }
    return { revoked };
  });
}

export interface PuniDelegationEndPorts extends PuniTreeRevocationPorts {
  readonly transactionRunner: PuniTransactionRunner;
  readonly clock: PuniClock;
  readonly grants: PuniTreeRevocationPorts['grants'] &
    Pick<PuniGrantRepository, 'byId'> &
    PuniEndedDelegationRepository;
  readonly logFailure: (what: string, cause: unknown) => void;
}

/**
 * The daily job that revokes each active delegation past its end that no refresh has met, with its
 * tree and families, as a refresh past its end does: each in a transaction under its organization's
 * and tree's locks, read again there, so one a refresh revoked meanwhile is left as it is.
 */
export async function endExpiredDelegations(ports: PuniDelegationEndPorts): Promise<number> {
  const now = ports.clock.now();
  const failed: string[] = [];
  let ended = 0;
  for (const found of await ports.grants.activeDelegationsEndedBy(now)) {
    try {
      const isEnded = await ports.transactionRunner.run(async () => {
        await lockTreeOf(ports, found);
        const grant = await ports.grants.byId(found.id);
        if (grant?.state !== 'active' || grant.expiresAt > now) return false;
        await revokeGrantTree(ports, grant);
        return true;
      });
      if (isEnded) ended += 1;
    } catch (cause) {
      ports.logFailure(`the delegation ${found.id} past its end cannot be revoked`, cause);
      failed.push(found.id);
    }
  }
  if (failed.length > 0) throw new PuniDelegationsNotEnded({ details: { grants: failed } });
  return ended;
}
