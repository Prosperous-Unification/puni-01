import { randomUUID } from 'node:crypto';
import { createTestDnsResolver } from '@puni-monorepo/user-platform-dns';
import {
  claimDomain,
  joinOrganization,
  type PuniDomainPorts,
  setJoinPolicy,
  verifyDomain,
} from '@puni-monorepo/user-platform-organizations';
import type { PuniOrganization, PuniPerson } from '@puni-monorepo/user-platform-ports';
import type { openTestStore } from './stores';

type SeededRepositories = Pick<
  Awaited<ReturnType<typeof openTestStore>>,
  | 'transactionRunner'
  | 'locks'
  | 'people'
  | 'organizations'
  | 'memberships'
  | 'domainClaims'
  | 'joinPolicies'
> & {
  /** Makes a verified account by auth's own sign-up and verification, in a store of auth's. */
  readonly signUpVerified?: (person: Pick<PuniPerson, 'name' | 'email'>) => Promise<PuniPerson>;
};
type JoinRule =
  { readonly mode: 'automatic'; readonly defaultRole: 'member' } | { readonly mode: 'invite-only' };

const roles = ['owner', 'admin', 'member'] as const;

const noConnections: PuniDomainPorts['ssoConnections'] = {
  idsOfOrganization: () => Promise.resolve([]),
  markDomainVerifiedAt: () => Promise.resolve(),
  lock: (id) => Promise.reject(new Error(`a fixture organization has no connection ${id} to lock`)),
  markDomainUnverifiedAt: ({ domain }) =>
    Promise.reject(new Error(`a fixture domain does not lapse, as ${domain} would`)),
};

/**
 * Adds what a proof of flow 1 finds already there: two organizations, each with a domain its owner
 * proved by the TXT record in `txtRecords`, its join policy and members whose verified addresses are
 * at it, and a person of neither. Names and ids are new at each call. Where the store is auth's, each
 * person signs up and verifies as anybody does; else they are rows of the store. Sign-ins,
 * connections and links are the proof's own to make. Members join by the membership path, and the
 * owner sets the join policy by its route's path.
 */
export async function addFlow1Fixtures({
  transactionRunner,
  locks,
  people,
  organizations,
  memberships,
  domainClaims,
  joinPolicies,
  signUpVerified,
}: SeededRepositories) {
  const joinPorts = {
    transactionRunner,
    locks,
    organizations,
    memberships,
    clock: { now: () => new Date() },
  };
  const txtRecords = new Map<string, readonly string[]>();
  const domainPorts: PuniDomainPorts = {
    ...joinPorts,
    domainClaims,
    ids: { unique: randomUUID },
    dnsResolver: createTestDnsResolver({ txt: txtRecords }),
    ssoConnections: noConnections,
  };
  const run = randomUUID().slice(0, 8);
  const addPerson = async (name: string, domain: string): Promise<PuniPerson> => {
    const email = `${name}@${domain}`;
    if (signUpVerified !== undefined) return signUpVerified({ name, email });
    const person = { id: randomUUID(), name, email, emailVerified: true };
    await people.add(person);
    return person;
  };
  // The people come first, since a sign-up is a request of its own that no transaction may hold.
  const addPeopleAt = async (domain: string) => {
    const [owner, admin, member] = [
      await addPerson('owner', domain),
      await addPerson('admin', domain),
      await addPerson('member', domain),
    ];
    return { owner, admin, member };
  };
  const domainOf = (name: string) => `${name}-${run}.example`;
  const atAutomatic = await addPeopleAt(domainOf('automatic'));
  const atInviteOnly = await addPeopleAt(domainOf('invite-only'));
  const outsider = await addPerson('outsider', `outside-${run}.example`);

  // Each step is a transaction of its own: the proof asks DNS outside any transaction.
  const addOrganization = async (
    name: string,
    rule: JoinRule,
    members: Awaited<ReturnType<typeof addPeopleAt>>,
  ) => {
    const slug = `${name}-${run}`;
    const domain = domainOf(name);
    const organization: PuniOrganization = { id: randomUUID(), name, slug };
    await transactionRunner.run(() => organizations.add(organization));
    for (const role of roles) {
      const answer = await joinOrganization(joinPorts, {
        kind: 'join',
        organization: organization.id,
        person: members[role].id,
        role,
        by: { kind: 'system' },
      });
      if ('refusal' in answer) {
        throw new Error(`a fixture member was refused: ${answer.refusal.error_description}`);
      }
    }
    const asked = { organization: organization.id, domain, person: members.owner.id };
    const claimed = await claimDomain(domainPorts, asked);
    if ('refusal' in claimed) {
      throw new Error(`a fixture claim was refused: ${claimed.refusal.error_description}`);
    }
    txtRecords.set(claimed.claim.recordName, [claimed.claim.challenge]);
    const proved = await verifyDomain(domainPorts, asked);
    if ('refusal' in proved) {
      throw new Error(`a fixture proof was refused: ${proved.refusal.error_description}`);
    }
    const set = await setJoinPolicy({ ...domainPorts, joinPolicies }, { ...asked, rule });
    if ('refusal' in set) {
      throw new Error(`a fixture join policy was refused: ${set.refusal.error_description}`);
    }
    const joinPolicy = { organization: organization.id, domain, ...rule };
    return { organization, domain, joinPolicy, ...members };
  };
  return {
    /** A person with a verified address at its domain joins by themself. */
    automatic: await addOrganization(
      'automatic',
      { mode: 'automatic', defaultRole: 'member' },
      atAutomatic,
    ),
    inviteOnly: await addOrganization('invite-only', { mode: 'invite-only' }, atInviteOnly),
    outsider,
    txtRecords: txtRecords as ReadonlyMap<string, readonly string[]>,
  };
}
