import { type } from 'arktype';
import type { DBAdapter } from 'better-auth';
import { accessCatalogue, type PuniOrganizationRole } from '@puni-monorepo/user-platform-domain';
import type {
  PuniMembership,
  PuniMembershipRepository,
  PuniOrganizationRepository,
  PuniPersonRepository,
} from '@puni-monorepo/user-platform-ports';
import { storedTableOf } from './stored-table';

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

export function createOrganizationRepository({
  authAdapter,
}: AuthStorage): PuniOrganizationRepository {
  const organizations = storedTableOf({
    authAdapter,
    table: 'organization',
    readRow: organizationRow,
  });
  return {
    add: ({ id, name, slug }) => organizations.add({ id, name, slug, createdAt: new Date() }),
    byId: (id) => organizations.find({ id }),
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
