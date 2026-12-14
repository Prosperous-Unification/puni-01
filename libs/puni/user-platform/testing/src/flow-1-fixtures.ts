import { randomUUID } from 'node:crypto';
import type {
  PuniJoinPolicy,
  PuniMembership,
  PuniOrganization,
  PuniPerson,
} from '@puni-monorepo/user-platform-ports';
import type { openTestStore } from './stores';

type SeededRepositories = Pick<
  Awaited<ReturnType<typeof openTestStore>>,
  'transactionRunner' | 'people' | 'organizations' | 'memberships' | 'domainClaims' | 'joinPolicies'
>;
type JoinRule =
  { readonly mode: 'automatic'; readonly defaultRole: 'member' } | { readonly mode: 'invite-only' };

/**
 * Adds what a proof of flow 1 finds already there: two organizations, each with a verified domain,
 * its join policy and members whose verified addresses are at it, and a person of neither. Names
 * and ids are new at each call. Sign-ins, connections and links are the proof's own to make.
 */
export async function addFlow1Fixtures({
  transactionRunner,
  people,
  organizations,
  memberships,
  domainClaims,
  joinPolicies,
}: SeededRepositories) {
  const run = randomUUID().slice(0, 8);
  const addPerson = async (name: string, domain: string): Promise<PuniPerson> => {
    const email = `${name}@${domain}`;
    const person = { id: randomUUID(), name, email, emailVerified: true };
    await people.add(person);
    return person;
  };
  const addOrganization = async (name: string, rule: JoinRule) => {
    const slug = `${name}-${run}`;
    const domain = `${slug}.example`;
    const organization: PuniOrganization = { id: randomUUID(), name, slug };
    await organizations.add(organization);
    const key = { organization: organization.id, domain };
    await domainClaims.add({ ...key, challenge: randomUUID(), state: 'verified' });
    const joinPolicy: PuniJoinPolicy = { ...key, ...rule };
    await joinPolicies.set(joinPolicy);
    const addMember = async (role: PuniMembership['role']): Promise<PuniPerson> => {
      const person = await addPerson(role, domain);
      await memberships.add({ organization: organization.id, person: person.id, role });
      return person;
    };
    return {
      organization,
      domain,
      joinPolicy,
      owner: await addMember('owner'),
      admin: await addMember('admin'),
      member: await addMember('member'),
    };
  };
  return transactionRunner.run(async () => ({
    /** A person with a verified address at its domain joins by themself. */
    automatic: await addOrganization('automatic', { mode: 'automatic', defaultRole: 'member' }),
    inviteOnly: await addOrganization('invite-only', { mode: 'invite-only' }),
    outsider: await addPerson('outsider', `outside-${run}.example`),
  }));
}
