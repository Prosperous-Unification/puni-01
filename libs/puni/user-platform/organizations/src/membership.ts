import type { PuniNamedErrorBody } from '@puni-monorepo/user-platform-contracts';
import {
  isDemotion,
  membershipRefusalReason,
  type PuniGrant,
  type PuniMembershipRefusalReason,
  type PuniOrganizationRole,
  type PuniScimRole,
} from '@puni-monorepo/user-platform-domain';
import type {
  PuniActivity,
  PuniActivityActor,
  PuniFeedEvents,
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
import { queueOrganizationEvent } from './events';
import { PuniConnectionsUnsettled, PuniGrantChanged, PuniOrganizationNotCreated } from './failures';
import { admitBySelfGrant, type PuniLiveSelfGrantPorts } from './selection';

export interface PuniJoinPorts extends PuniActivityLogPorts {
  readonly transactionRunner: PuniTransactionRunner;
  readonly locks: PuniLockPort;
  readonly organizations: Pick<PuniOrganizationRepository, 'byId' | 'addActivity'>;
  readonly memberships: Pick<PuniMembershipRepository, 'byKey' | 'add'>;
}

/** Its `grants` record the use of the asker's self grant, which each change by a member is. */
export interface PuniMembershipPorts extends PuniJoinPorts, PuniLiveSelfGrantPorts {
  readonly organizations: Pick<PuniOrganizationRepository, 'byId' | 'remove' | 'addActivity'>;
  readonly memberships: Omit<PuniMembershipRepository, 'ofPerson'>;
  readonly people: Pick<PuniPersonRepository, 'byId'>;
  readonly invitations: PuniInvitationRepository;
  readonly grants: Pick<PuniGrantRepository, 'activeOfPerson' | 'activeChildrenOf' | 'replace'> &
    PuniOrganizationGrantRepository &
    PuniLiveSelfGrantPorts['grants'];
  readonly ssoConnections: Pick<
    PuniSsoConnectionRepository,
    'idsOfOrganization' | 'lock' | 'remove'
  >;
  /** Why an owner may not stop being one: an organization that enforces SSO keeps one with a passkey. */
  readonly ownerPasskeyLossRefusal: (asked: {
    readonly organization: string;
    readonly person: string;
  }) => Promise<PuniNamedErrorBody | undefined>;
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
  'email-not-verified': 'verify your email address first',
  'invitation-not-found': 'the organization has no pending invitation of this id',
  'not-the-invitee': 'the invitation is for another email address',
  'organization-not-found': 'there is no such organization',
  'self-grant-required': 'this needs a live self grant for the organization: select it first',
};

function refuse(name: PuniRefusalName): { readonly refusal: PuniNamedErrorBody } {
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
 * its creator the owner, and logs it there; the plugin writes that membership itself, so it is told
 * of here. A refusal of the plugin rolls back all it wrote; an account whose email address is not
 * verified is refused as `email-not-verified` before it.
 */
export async function createOrganization<Refusal>(
  ports: PuniActivityLogPorts & {
    readonly transactionRunner: PuniTransactionRunner;
    readonly people: Pick<PuniPersonRepository, 'byId'>;
    readonly feedEvents: PuniFeedEvents;
  },
  by: PuniSignedInActor,
  create: () => Promise<{ readonly organization: string } | { readonly refusal: Refusal }>,
): Promise<{ readonly organization: string } | { readonly refusal: Refusal | PuniNamedErrorBody }> {
  let refused: { readonly refusal: Refusal | PuniNamedErrorBody } | undefined;
  try {
    return await ports.transactionRunner.run(async () => {
      if ((await ports.people.byId(by.person))?.emailVerified !== true) {
        refused = refuse('email-not-verified');
        throw new PuniOrganizationNotCreated({ details: {} });
      }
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
      const payload = { person: by.person, role: 'owner' } as const;
      await queueOrganizationEvent(ports, organization, { kind: 'membership-changed', payload });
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

interface PuniRevocationPorts {
  readonly grants: Pick<PuniGrantRepository, 'activeOfPerson' | 'activeChildrenOf' | 'replace'>;
}

/** The active grants of `roots` and every active one below them. */
async function withDescendants(
  { grants }: PuniRevocationPorts,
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

/** Revokes each of `roots` and every active grant below them, each by a versioned replace. */
export async function revokeGrants(ports: PuniRevocationPorts, roots: readonly PuniGrant[]) {
  for (const grant of await withDescendants(ports, roots)) {
    const revoked = { ...grant, state: 'revoked', version: grant.version + 1 } as const;
    if ((await ports.grants.replace(revoked)) === 'stale') {
      throw new PuniGrantChanged({ details: { grant: grant.id } });
    }
  }
}

/** The member's self grants and delegations in the organization, with every one below them. */
async function revokeGrantsOfMember(ports: PuniRevocationPorts, member: PuniMembership) {
  const ofPerson = await ports.grants.activeOfPerson(member.person);
  await revokeGrants(
    ports,
    ofPerson.filter((grant) => grant.organization === member.organization),
  );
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
  {
    member,
    connections,
  }: { readonly member: PuniMembership | undefined; readonly connections: readonly string[] },
): Promise<PuniMembershipAnswer> {
  const { organization } = change;
  if (change.kind === 'delete-organization') {
    await revokeGrants(ports, await ports.grants.activeOfOrganization(organization));
    const target = `organization:${organization}`;
    await record(ports, change, { action: 'organization.delete', target, summary: 'deleted' });
    // Only those it locked: one registered since finds no member, so its registration removes it.
    for (const id of connections) await ports.ssoConnections.remove(id);
    await ports.organizations.remove(organization);
    return { membership: undefined };
  }
  if (member === undefined) return refuse('member-not-found');
  const target = `member:${member.person}`;
  if (change.kind === 'change-role') {
    if (member.role === change.role) return { membership: member };
    const changed = { ...member, role: change.role };
    await ports.memberships.replace(changed);
    if (isDemotion(member.role, change.role)) await revokeGrantsOfMember(ports, member);
    const summary = `changed a role from ${member.role} to ${change.role}`;
    await record(ports, change, { action: 'member.role-change', target, summary });
    return { membership: changed };
  }
  await revokeGrantsOfMember(ports, member);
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
  locked: readonly string[],
): Promise<PuniMembershipAnswer | 'more-to-lock'> {
  const { organization, by } = change;
  await ports.locks.lock(`organization:${organization}`);
  await ports.locks.lock(`session:${by.session}`);
  const connections =
    change.kind === 'delete-organization'
      ? await ports.ssoConnections.idsOfOrganization(organization)
      : [];
  if (connections.some((id) => !locked.includes(id))) return 'more-to-lock';
  const grant = await admitBySelfGrant(ports, { session: by.session, organization });
  if (grant?.person !== by.person) return refuse('self-grant-required');
  const members = await ports.memberships.ofOrganization(organization);
  const membershipOf = (person: string | undefined) =>
    members.find((membership) => membership.person === person);
  const member = membershipOf(memberOf(change));
  const newRole = change.kind === 'change-role' ? change.role : undefined;
  const reason = membershipRefusalReason({
    change: change.kind,
    actorRole: membershipOf(by.person)?.role,
    memberRole: member?.role,
    newRole,
    owners: members.filter(({ role }) => role === 'owner').length,
  });
  if (reason !== undefined) return refuse(reason);
  if (member?.role === 'owner' && newRole !== 'owner' && change.kind !== 'delete-organization') {
    const lost = await ports.ownerPasskeyLossRefusal({ organization, person: member.person });
    if (lost !== undefined) return { refusal: lost };
  }
  return applyChange(ports, change, { member, connections });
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
 * revokes the member's self grants and delegations there on a removal or a demotion (`isDemotion`),
 * and writes the change's row of the activity log. A change asked by a member needs their live self
 * grant there. A join needs fewer ports, so the fixtures call `joinOrganization` itself.
 */
export function changeMembership(
  ports: PuniMembershipPorts,
  change: PuniMembershipChange,
): Promise<PuniMembershipAnswer> {
  if (change.kind === 'join') return joinOrganization(ports, change);
  if (change.kind === 'accept-invitation') return acceptInvitation(ports, change);
  return changeByMember(ports, change);
}

export interface PuniDirectoryPorts extends PuniActivityLogPorts, PuniRevocationPorts {
  readonly transactionRunner: PuniTransactionRunner;
  readonly locks: PuniLockPort;
  readonly memberships: Pick<PuniMembershipRepository, 'byKey' | 'add' | 'replace' | 'remove'>;
}

/** The role a SCIM connection's directory gives the person now, or none where it holds them no more. */
interface PuniDirectoryChange {
  readonly organization: string;
  readonly person: string;
  readonly role: PuniScimRole | undefined;
  readonly by: PuniActivityActor;
}

/**
 * The membership path of a directory: under `organization:<id>`, taken before the membership is read,
 * it joins, changes the role of or removes the person as its groups say, revokes their grants there
 * on a removal or a demotion, and logs what changed. An owner is left as they are.
 */
export function applyDirectoryChange(
  ports: PuniDirectoryPorts,
  { organization, person, role, by }: PuniDirectoryChange,
): Promise<PuniMembership | undefined> {
  return ports.transactionRunner.run(async () => {
    await ports.locks.lock(`organization:${organization}`);
    const member = await ports.memberships.byKey({ organization, person });
    if (member?.role === 'owner' || member?.role === role) return member;
    const log = (action: string, summary: string) =>
      recordActivity(ports, {
        organization,
        actor: by,
        action,
        target: `member:${person}`,
        summary,
      });
    if (role === undefined) {
      if (member === undefined) return undefined;
      await revokeGrantsOfMember(ports, member);
      await ports.memberships.remove(member);
      await log('member.remove', `the directory removed a member with the role ${member.role}`);
      return undefined;
    }
    const changed = { organization, person, role };
    if (member === undefined) {
      await ports.memberships.add(changed);
      await log('member.join', `joined as ${role} by the directory`);
      return changed;
    }
    await ports.memberships.replace(changed);
    if (isDemotion(member.role, role)) await revokeGrantsOfMember(ports, member);
    await log('member.role-change', `the directory changed a role from ${member.role} to ${role}`);
    return changed;
  });
}
