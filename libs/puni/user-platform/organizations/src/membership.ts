import type { PuniNamedErrorBody } from '@puni-monorepo/user-platform-contracts';
import {
  membershipRefusalReason,
  type PuniGrant,
  type PuniMembershipRefusalReason,
  type PuniOrganizationRole,
} from '@puni-monorepo/user-platform-domain';
import type {
  PuniActivity,
  PuniActivityActor,
  PuniGrantRepository,
  PuniInvitationRepository,
  PuniLockPort,
  PuniMembership,
  PuniMembershipRepository,
  PuniOrganizationGrantRepository,
  PuniOrganizationRepository,
  PuniPersonRepository,
  PuniSsoConnectionRepository,
  PuniTransactionRunner,
} from '@puni-monorepo/user-platform-ports';
import { type PuniActivityLogPorts, recordActivity } from './activity-log';
import { PuniConnectionsUnsettled, PuniGrantChanged, PuniOrganizationNotCreated } from './failures';
import { liveSelfGrantOf, type PuniLiveSelfGrantPorts } from './selection';

export interface PuniJoinPorts extends PuniActivityLogPorts {
  readonly transactionRunner: PuniTransactionRunner;
  readonly locks: PuniLockPort;
  readonly organizations: Pick<PuniOrganizationRepository, 'byId' | 'addActivity'>;
  readonly memberships: Pick<PuniMembershipRepository, 'byKey' | 'add'>;
}

export interface PuniMembershipPorts extends PuniJoinPorts, PuniLiveSelfGrantPorts {
  readonly organizations: Pick<PuniOrganizationRepository, 'byId' | 'remove' | 'addActivity'>;
  readonly memberships: Omit<PuniMembershipRepository, 'ofPerson'>;
  readonly people: Pick<PuniPersonRepository, 'byId'>;
  readonly invitations: PuniInvitationRepository;
  readonly grants: Pick<PuniGrantRepository, 'activeOfPerson' | 'activeChildrenOf' | 'replace'> &
    PuniOrganizationGrantRepository;
  readonly ssoConnections: Pick<
    PuniSsoConnectionRepository,
    'idsOfOrganization' | 'lock' | 'remove'
  >;
}

/** Who asks, in a session of theirs, whose self grant in the organization must be live. */
interface PuniSignedInActor {
  readonly person: string;
  readonly session: string;
}

/** A member added by the organization's join policy, an SSO sign-in or a SCIM directory. */
export interface PuniJoin {
  readonly kind: 'join';
  readonly organization: string;
  readonly person: string;
  readonly role: PuniOrganizationRole;
  readonly by: PuniActivityActor;
}

type PuniChangeByMember =
  | { readonly kind: 'remove'; readonly person: string }
  | { readonly kind: 'leave' }
  | { readonly kind: 'change-role'; readonly person: string; readonly role: PuniOrganizationRole }
  | { readonly kind: 'delete-organization' };

export type PuniMembershipChange =
  | PuniJoin
  | {
      readonly kind: 'accept-invitation';
      readonly organization: string;
      readonly invitation: string;
      readonly by: PuniSignedInActor;
    }
  | (PuniChangeByMember & { readonly organization: string; readonly by: PuniSignedInActor });

type PuniMembershipAnswer =
  { readonly membership: PuniMembership | undefined } | { readonly refusal: PuniNamedErrorBody };

type PuniRefusalName =
  | PuniMembershipRefusalReason
  | 'already-a-member'
  | 'email-not-verified'
  | 'invitation-not-found'
  | 'not-the-invitee'
  | 'organization-not-found'
  | 'self-grant-required';

const refusals: Readonly<Record<PuniRefusalName, string>> = {
  'not-permitted': 'your role in the organization does not permit this change',
  'member-not-found': 'the organization has no such member',
  'last-owner': 'the organization would be left without an owner',
  'already-a-member': 'the person is a member of the organization already',
  'email-not-verified': 'verify your email address before you accept an invitation',
  'invitation-not-found': 'the organization has no pending invitation of this id',
  'not-the-invitee': 'the invitation is for another email address',
  'organization-not-found': 'there is no such organization',
  'self-grant-required': 'this needs a live self grant for the organization: select it first',
};

function refuse(name: PuniRefusalName): PuniMembershipAnswer {
  return { refusal: { error: name, error_description: refusals[name] } };
}

/** How many times a deletion locks the organization's connections before it gives up. */
const deletionAttempts = 3;

function record(
  ports: PuniActivityLogPorts,
  { organization, by }: { readonly organization: string; readonly by: PuniSignedInActor },
  activity: Pick<PuniActivity, 'action' | 'target' | 'summary'>,
): Promise<void> {
  const actor = { kind: 'person', id: by.person } as const;
  return recordActivity(ports, { organization, actor, session: by.session, ...activity });
}

/** Adds the member under the organization's lock, which every membership change takes first. */
export function joinOrganization(
  ports: PuniJoinPorts,
  { organization, person, role, by }: PuniJoin,
): Promise<PuniMembershipAnswer> {
  return ports.transactionRunner.run(async () => {
    await ports.locks.lock(`organization:${organization}`);
    if ((await ports.organizations.byId(organization)) === undefined) {
      return refuse('organization-not-found');
    }
    if ((await ports.memberships.byKey({ organization, person })) !== undefined) {
      return refuse('already-a-member');
    }
    const membership = { organization, person, role };
    await ports.memberships.add(membership);
    const target = `member:${person}`;
    await recordActivity(ports, {
      organization,
      actor: by,
      action: 'member.join',
      target,
      summary: `joined as ${role}`,
    });
    return { membership };
  });
}

/**
 * Makes an organization by `create`, the plugin's endpoint, which joins this transaction and makes
 * its creator the owner, and logs it there. A refusal of the plugin rolls back all it wrote.
 */
export async function createOrganization<Refusal>(
  ports: PuniActivityLogPorts & { readonly transactionRunner: PuniTransactionRunner },
  by: PuniSignedInActor,
  create: () => Promise<{ readonly organization: string } | { readonly refusal: Refusal }>,
): Promise<{ readonly organization: string } | { readonly refusal: Refusal }> {
  let refused: { readonly refusal: Refusal } | undefined;
  try {
    return await ports.transactionRunner.run(async () => {
      const created = await create();
      if ('refusal' in created) {
        refused = created;
        throw new PuniOrganizationNotCreated({ details: {} });
      }
      const { organization } = created;
      await record(
        ports,
        { organization, by },
        {
          action: 'organization.create',
          target: `organization:${organization}`,
          summary: 'created, with its creator as owner',
        },
      );
      return created;
    });
  } catch (cause) {
    if (refused === undefined || !(cause instanceof PuniOrganizationNotCreated)) throw cause;
    return refused;
  }
}

function acceptInvitation(
  ports: PuniMembershipPorts,
  change: Extract<PuniMembershipChange, { readonly kind: 'accept-invitation' }>,
): Promise<PuniMembershipAnswer> {
  const { organization, invitation: id, by } = change;
  return ports.transactionRunner.run(async () => {
    await ports.locks.lock(`organization:${organization}`);
    const invitation = await ports.invitations.byId(id);
    const isOpen =
      invitation?.organization === organization &&
      invitation.state === 'pending' &&
      invitation.expiresAt > ports.clock.now();
    if (!isOpen) return refuse('invitation-not-found');
    const person = await ports.people.byId(by.person);
    if (person?.email.toLowerCase() !== invitation.email.toLowerCase()) {
      return refuse('not-the-invitee');
    }
    if (!person.emailVerified) return refuse('email-not-verified');
    if ((await ports.memberships.byKey({ organization, person: person.id })) !== undefined) {
      return refuse('already-a-member');
    }
    if ((await ports.invitations.accept(id)) === 'not-pending')
      return refuse('invitation-not-found');
    const membership = { organization, person: person.id, role: invitation.role };
    await ports.memberships.add(membership);
    await record(ports, change, {
      action: 'invitation.accept',
      target: `invitation:${id}`,
      summary: `accepted an invitation as ${invitation.role}`,
    });
    return { membership };
  });
}

/** The active grants of `roots` and every active one below them. */
async function withDescendants(
  { grants }: PuniMembershipPorts,
  roots: readonly PuniGrant[],
): Promise<readonly PuniGrant[]> {
  const found = new Map<string, PuniGrant>();
  let next = roots;
  while (next.length > 0) {
    for (const grant of next) found.set(grant.id, grant);
    const children = await grants.activeChildrenOf(next.map(({ id }) => id));
    next = children.filter(({ id }) => !found.has(id));
  }
  return [...found.values()];
}

async function revokeGrants(ports: PuniMembershipPorts, roots: readonly PuniGrant[]) {
  for (const grant of await withDescendants(ports, roots)) {
    const revoked = { ...grant, state: 'revoked', version: grant.version + 1 } as const;
    if ((await ports.grants.replace(revoked)) === 'stale') {
      throw new PuniGrantChanged({ details: { grant: grant.id } });
    }
  }
}

type PuniHeldChange = PuniChangeByMember & {
  readonly organization: string;
  readonly by: PuniSignedInActor;
};

function memberOf(change: PuniHeldChange): string | undefined {
  if (change.kind === 'leave') return change.by.person;
  return change.kind === 'delete-organization' ? undefined : change.person;
}

async function applyChange(
  ports: PuniMembershipPorts,
  change: PuniHeldChange,
  member: PuniMembership | undefined,
): Promise<PuniMembershipAnswer> {
  const { organization } = change;
  if (change.kind === 'delete-organization') {
    await revokeGrants(ports, await ports.grants.activeOfOrganization(organization));
    const target = `organization:${organization}`;
    await record(ports, change, { action: 'organization.delete', target, summary: 'deleted' });
    for (const id of await ports.ssoConnections.idsOfOrganization(organization)) {
      await ports.ssoConnections.remove(id);
    }
    await ports.organizations.remove(organization);
    return { membership: undefined };
  }
  if (member === undefined) return refuse('member-not-found');
  const target = `member:${member.person}`;
  if (change.kind === 'change-role') {
    if (member.role === change.role) return { membership: member };
    const changed = { ...member, role: change.role };
    await ports.memberships.replace(changed);
    const summary = `changed a role from ${member.role} to ${change.role}`;
    await record(ports, change, { action: 'member.role-change', target, summary });
    return { membership: changed };
  }
  const ofPerson = await ports.grants.activeOfPerson(member.person);
  await revokeGrants(
    ports,
    ofPerson.filter((grant) => grant.organization === organization),
  );
  await ports.memberships.remove(member);
  const [action, summary] =
    change.kind === 'leave'
      ? ['member.leave', `left as ${member.role}`]
      : ['member.remove', `removed a member with the role ${member.role}`];
  await record(ports, change, { action, target, summary });
  return { membership: undefined };
}

/** Under the organization's and the session's locks; `more-to-lock` where a connection was added. */
async function changeHeld(
  ports: PuniMembershipPorts,
  change: PuniHeldChange,
  connections: readonly string[],
): Promise<PuniMembershipAnswer | 'more-to-lock'> {
  const { organization, by } = change;
  await ports.locks.lock(`organization:${organization}`);
  await ports.locks.lock(`session:${by.session}`);
  if (change.kind === 'delete-organization') {
    const now = await ports.ssoConnections.idsOfOrganization(organization);
    if (now.some((id) => !connections.includes(id))) return 'more-to-lock';
  }
  const grant = await liveSelfGrantOf(ports, { session: by.session, organization });
  if (grant?.person !== by.person) return refuse('self-grant-required');
  const members = await ports.memberships.ofOrganization(organization);
  const membershipOf = (person: string | undefined) =>
    members.find((membership) => membership.person === person);
  const member = membershipOf(memberOf(change));
  const reason = membershipRefusalReason({
    change: change.kind,
    actorRole: membershipOf(by.person)?.role,
    memberRole: member?.role,
    newRole: change.kind === 'change-role' ? change.role : undefined,
    owners: members.filter(({ role }) => role === 'owner').length,
  });
  return reason === undefined ? applyChange(ports, change, member) : refuse(reason);
}

async function changeByMember(
  ports: PuniMembershipPorts,
  change: PuniHeldChange,
): Promise<PuniMembershipAnswer> {
  const { organization } = change;
  for (let attempt = 1; attempt <= deletionAttempts; attempt += 1) {
    // Taken before the organization, as a sign-in through one holds its row and then reads members.
    const connections =
      change.kind === 'delete-organization'
        ? await ports.ssoConnections.idsOfOrganization(organization)
        : [];
    const answer = await ports.transactionRunner.run(async () => {
      for (const id of connections) await ports.ssoConnections.lock(id);
      return changeHeld(ports, change, connections);
    });
    if (answer !== 'more-to-lock') return answer;
  }
  throw new PuniConnectionsUnsettled({ details: { organization, attempts: deletionAttempts } });
}

/**
 * The one path of every membership change. In one transaction it takes the lock row
 * `organization:<id>` before it reads roles, the invitation or the membership, makes the change,
 * revokes the self grants and delegations that rested on what it removed, and writes the change's
 * row of the activity log. A change asked by a member needs their live self grant there. A join
 * needs fewer ports, so the fixtures call `joinOrganization` itself; `createOrganization` makes one.
 */
export function changeMembership(
  ports: PuniMembershipPorts,
  change: PuniMembershipChange,
): Promise<PuniMembershipAnswer> {
  if (change.kind === 'join') return joinOrganization(ports, change);
  if (change.kind === 'accept-invitation') return acceptInvitation(ports, change);
  return changeByMember(ports, change);
}
