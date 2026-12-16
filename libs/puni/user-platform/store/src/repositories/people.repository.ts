import { type } from 'arktype';
import type { DBAdapter, Where } from 'better-auth';
import { accessCatalogue, type PuniOrganizationRole } from '@puni-monorepo/user-platform-domain';
import type {
  PuniActivity,
  PuniActivityFilter,
  PuniInvitationRepository,
  PuniMembership,
  PuniMembershipRepository,
  PuniOrganizationRepository,
  PuniPersonRepository,
} from '@puni-monorepo/user-platform-ports';
import { PuniStoredRowRefused } from '../failures';
import { optionalText, storedTableOf } from './stored-table';

interface AuthStorage {
  readonly authAdapter: DBAdapter;
}

export const storedRole = type('string').narrow(
  (role, context): role is PuniOrganizationRole =>
    Object.hasOwn(accessCatalogue.roles, role) || context.mustBe('a role of the catalogue'),
);

const personRow = type({
  '+': 'delete',
  id: 'string',
  name: 'string',
  email: 'string',
  emailVerified: 'boolean',
});
const organizationRow = type({ '+': 'delete', id: 'string', name: 'string', slug: 'string' });
const memberRow = type({ organizationId: 'string', userId: 'string', role: storedRole });
const activityRow = type({
  '+': 'delete',
  organization: 'string',
  actorKind: "'person' | 'scim-connection' | 'system'",
  actorId: optionalText,
  session: optionalText,
  action: 'string',
  target: 'string',
  summary: 'string',
  at: 'Date',
});
const invitationRow = type({
  '+': 'delete',
  id: 'string',
  organizationId: 'string',
  email: 'string',
  // The plugin writes no role where the invitation names none, and then makes a member.
  role: type('null')
    .pipe((): PuniOrganizationRole => 'member')
    .or(storedRole),
  status: "'pending' | 'accepted' | 'rejected' | 'canceled'",
  expiresAt: 'Date',
});

/** An address is kept in lower case, as better-auth writes and looks it up. */
export function createPersonRepository({ authAdapter }: AuthStorage): PuniPersonRepository {
  const people = storedTableOf({ authAdapter, table: 'user', readRow: personRow });
  return {
    async add({ id, name, email, emailVerified }) {
      const now = new Date();
      const address = email.toLowerCase();
      await people.add({
        id,
        name,
        email: address,
        emailVerified,
        createdAt: now,
        updatedAt: now,
      });
    },
    byId: (id) => people.find({ id }),
    byEmail: (email) => people.find({ email: email.toLowerCase() }),
  };
}

function activityOf(row: typeof activityRow.infer): PuniActivity {
  const { actorKind, actorId, ...activity } = row;
  if (actorKind === 'system') return { ...activity, actor: { kind: actorKind } };
  if (actorId !== undefined) return { ...activity, actor: { kind: actorKind, id: actorId } };
  throw new PuniStoredRowRefused({
    details: { table: 'activity_log', problems: [`actorId must be set for ${actorKind}`] },
  });
}

function activityWhereOf({ organization, action, actor, from, to }: PuniActivityFilter): Where[] {
  const where: Where[] = [{ field: 'organization', value: organization }];
  if (action !== undefined) where.push({ field: 'action', value: action });
  if (actor !== undefined) where.push({ field: 'actorKind', value: actor.kind });
  if (actor !== undefined && actor.kind !== 'system') {
    where.push({ field: 'actorId', value: actor.id });
  }
  if (from !== undefined) where.push({ field: 'at', operator: 'gte', value: from });
  if (to !== undefined) where.push({ field: 'at', operator: 'lt', value: to });
  return where;
}

/** The rows that reference an organization go with it, by their foreign keys. */
export function createOrganizationRepository({
  authAdapter,
}: AuthStorage): PuniOrganizationRepository {
  const organizations = storedTableOf({
    authAdapter,
    table: 'organization',
    readRow: organizationRow,
  });
  const activities = storedTableOf({ authAdapter, table: 'activity_log', readRow: activityRow });
  return {
    add: ({ id, name, slug }) => organizations.add({ id, name, slug, createdAt: new Date() }),
    byId: (id) => organizations.find({ id }),
    remove: (id) => organizations.remove({ id }),
    addActivity: ({ actor, ...activity }) =>
      activities.add({
        ...activity,
        actorKind: actor.kind,
        actorId: actor.kind === 'system' ? undefined : actor.id,
      }),
    activityOf: async (organization) =>
      (await activities.list({ organization }))
        .map(activityOf)
        .sort((first, second) => first.at.getTime() - second.at.getTime()),
    hasActivity: async ({ organization, action, target }) =>
      (await activities.find({ organization, action, target })) !== undefined,
    activityMatching: async (filter) =>
      (
        await activities.listWhere(activityWhereOf(filter), {
          order: { field: 'at', direction: 'desc' },
          limit: filter.limit,
        })
      ).map(activityOf),
  };
}

export function createInvitationRepository({ authAdapter }: AuthStorage): PuniInvitationRepository {
  const invitations = storedTableOf({ authAdapter, table: 'invitation', readRow: invitationRow });
  return {
    async byId(id) {
      const row = await invitations.find({ id });
      if (row === undefined) return undefined;
      const { organizationId: organization, status: state, ...invitation } = row;
      return { ...invitation, organization, state };
    },
    async accept(id) {
      const pending = { id, status: 'pending' };
      const changed = await invitations.replaceMatching(pending, { status: 'accepted' });
      return changed === 0 ? 'not-pending' : 'accepted';
    },
  };
}

function membershipOf({ organizationId, userId, role }: typeof memberRow.infer): PuniMembership {
  return { organization: organizationId, person: userId, role };
}

export function createMembershipRepository({ authAdapter }: AuthStorage): PuniMembershipRepository {
  const members = storedTableOf({ authAdapter, table: 'member', readRow: memberRow });
  return {
    add: ({ organization, person, role }) =>
      members.add({ organizationId: organization, userId: person, role, createdAt: new Date() }),
    async byKey({ organization, person }) {
      const row = await members.find({ organizationId: organization, userId: person });
      return row === undefined ? undefined : membershipOf(row);
    },
    ofOrganization: async (organization) =>
      (await members.list({ organizationId: organization })).map(membershipOf),
    ofPerson: async (person) => (await members.list({ userId: person })).map(membershipOf),
    replace: ({ organization, person, role }) =>
      members.replace({ organizationId: organization, userId: person }, { role }),
    remove: ({ organization, person }) =>
      members.remove({ organizationId: organization, userId: person }),
  };
}
