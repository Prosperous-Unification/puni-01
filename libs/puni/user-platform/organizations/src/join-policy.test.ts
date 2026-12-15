import { describe, expect, test } from 'bun:test';
import type {
  PuniActivity,
  PuniDomainClaim,
  PuniJoinPolicy,
  PuniJoinRequest,
  PuniMembership,
  PuniPerson,
} from '@puni-monorepo/user-platform-ports';

const now = new Date('2026-12-15T00:00:00Z');
const domain = 'acme.example';

const personAt = (id: string, isVerified = true): PuniPerson => ({
  id,
  name: id,
  email: `${id}@${domain}`,
  emailVerified: isVerified,
});

/** In-memory ports that write down each lock and write in the order they come. */
function createPorts({
  policy = { organization: 'first', domain, mode: 'automatic', defaultRole: 'member' },
  claimState = 'verified',
  people = [personAt('ada'), personAt('eve', false), personAt('owen')],
}: {
  /** `null` for a domain whose policy nobody has set. */
  readonly policy?: PuniJoinPolicy | null;
  readonly claimState?: PuniDomainClaim['state'];
  readonly people?: readonly PuniPerson[];
} = {}) {
  const happened: string[] = [];
  const memberships: PuniMembership[] = [{ organization: 'first', person: 'owen', role: 'admin' }];
  const policies = new Map<string, PuniJoinPolicy>(
    policy === null ? [] : [[policy.organization, policy]],
  );
  const requests: PuniJoinRequest[] = [];
  const activity: PuniActivity[] = [];
  const claim: PuniDomainClaim = {
    organization: 'first',
    domain,
    challenge: 'c',
    state: claimState,
  };
  let next = 0;
  const ports = {
    happened,
    memberships: {
      byKey: ({ organization, person }: { organization: string; person: string }) => {
        happened.push(`read membership ${person}`);
        return Promise.resolve(
          memberships.find((one) => one.organization === organization && one.person === person),
        );
      },
      add: (membership: PuniMembership) => {
        happened.push(`add member ${membership.person} ${membership.role}`);
        memberships.push(membership);
        return Promise.resolve();
      },
    },
    activity,
    requests,
    clock: { now: () => now },
    ids: { unique: () => `request-${String((next += 1))}` },
    transactionRunner: {
      run: <T>(work: (transaction: unknown) => Promise<T>): Promise<T> => work(undefined),
    },
    locks: {
      lock: (key: string) => {
        happened.push(`lock ${key}`);
        return Promise.resolve();
      },
    },
    people: {
      byId: (id: string) => {
        happened.push(`read person ${id}`);
        return Promise.resolve(people.find((person) => person.id === id));
      },
    },
    organizations: {
      byId: (id: string) => Promise.resolve({ id, name: id, slug: id }),
      addActivity: (row: PuniActivity) => {
        activity.push(row);
        return Promise.resolve();
      },
    },
    domainClaims: {
      byKey: (key: { organization: string; domain: string }) =>
        Promise.resolve(key.organization === claim.organization ? claim : undefined),
      verifiedClaimOf: (name: string) => {
        happened.push(`read claim ${name}`);
        return Promise.resolve(name === domain && claim.state === 'verified' ? claim : undefined);
      },
    },
    joinPolicies: {
      byKey: ({ organization }: { organization: string }) => {
        happened.push('read policy');
        return Promise.resolve(policies.get(organization));
      },
      set: (set: PuniJoinPolicy) => {
        happened.push(`set policy ${set.mode}`);
        policies.set(set.organization, set);
        return Promise.resolve();
      },
    },
    joinRequests: {
      add: (request: PuniJoinRequest) => {
        happened.push(`add request ${request.id}`);
        requests.push(request);
        return Promise.resolve();
      },
      byId: (id: string) => Promise.resolve(requests.find((request) => request.id === id)),
      openOf: ({ person }: { person: string }) =>
        Promise.resolve(
          requests.find((request) => request.person === person && request.state === 'open'),
        ),
      openOfOrganization: () =>
        Promise.resolve(requests.filter((request) => request.state === 'open')),
      decide: (decision: Pick<PuniJoinRequest, 'id' | 'state'>) => {
        happened.push(`decide ${decision.id} ${decision.state}`);
        const index = requests.findIndex((request) => request.id === decision.id);
        const found = requests[index];
        if (found !== undefined) requests[index] = { ...found, ...decision };
        return Promise.resolve();
      },
    },
  };
  return { ports, memberships, policies };
}

async function loadJoinPolicy() {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  return import('./join-policy');
}

describe('[p10] an automatic join by the join policy', () => {
  test('takes the organization before it reads, and adds a verified person with the default role', async () => {
    const { applyJoinPolicy } = await loadJoinPolicy();
    const { ports, memberships } = createPorts();
    const joined = await applyJoinPolicy(ports, { person: 'ada', organization: 'first' });
    expect(joined).toEqual({ organization: 'first', person: 'ada', role: 'member' });
    expect(ports.happened.slice(0, 4)).toEqual([
      'lock organization:first',
      'read person ada',
      `read claim ${domain}`,
      'read policy',
    ]);
    expect(memberships).toContainEqual({ organization: 'first', person: 'ada', role: 'member' });
    expect(ports.activity.at(-1)).toMatchObject({
      actor: { kind: 'system' },
      action: 'member.join',
      target: 'member:ada',
    });
  });

  test('adds nobody under a policy of request to join or invite only, or none', async () => {
    const { applyJoinPolicy } = await loadJoinPolicy();
    const rules = [
      { organization: 'first', domain, mode: 'request-to-join' },
      { organization: 'first', domain, mode: 'invite-only' },
      null,
    ] as const;
    for (const policy of rules) {
      const { ports, memberships } = createPorts({ policy });
      expect(await applyJoinPolicy(ports, { person: 'ada', organization: 'first' })).toBe(
        undefined,
      );
      expect(memberships).toHaveLength(1);
    }
  });

  test('adds nobody whose address is not verified, nor at a domain another organization or none holds', async () => {
    const { applyJoinPolicy } = await loadJoinPolicy();
    const unverified = createPorts();
    expect(await applyJoinPolicy(unverified.ports, { person: 'eve', organization: 'first' })).toBe(
      undefined,
    );
    const elsewhere = createPorts();
    expect(await applyJoinPolicy(elsewhere.ports, { person: 'ada', organization: 'second' })).toBe(
      undefined,
    );
    const lapsed = createPorts({ claimState: 'lapsed' });
    expect(await applyJoinPolicy(lapsed.ports, { person: 'ada', organization: 'first' })).toBe(
      undefined,
    );
    for (const { memberships } of [unverified, elsewhere, lapsed]) {
      expect(memberships).toHaveLength(1);
    }
  });
});

describe('[p10] a change of the join policy', () => {
  test('takes the organization first, and is for an owner or admin at a verified domain only', async () => {
    const { setJoinPolicy } = await loadJoinPolicy();
    const { ports, policies } = createPorts();
    const rule = { mode: 'invite-only' } as const;
    const asked = { organization: 'first', domain, rule };
    expect(await setJoinPolicy(ports, { ...asked, person: 'owen', session: 's' })).toEqual({
      policy: { domain, mode: 'invite-only' },
    });
    expect(ports.happened.slice(0, 2)).toEqual(['lock organization:first', 'read membership owen']);
    expect(policies.get('first')?.mode).toBe('invite-only');
    expect(ports.activity.at(-1)).toMatchObject({
      action: 'join-policy.set',
      target: `domain:${domain}`,
      session: 's',
    });
    expect(await setJoinPolicy(ports, { ...asked, person: 'ada' })).toMatchObject({
      refusal: { error: 'not-permitted' },
    });
    const pending = createPorts({ claimState: 'pending' }).ports;
    expect(await setJoinPolicy(pending, { ...asked, person: 'owen' })).toMatchObject({
      refusal: { error: 'domain-not-verified' },
    });
  });
});

describe('[p10] a request to join', () => {
  const requestPolicy = { organization: 'first', domain, mode: 'request-to-join' } as const;

  test('takes the organization first, opens one request, and answers a second by the open one', async () => {
    const { requestToJoin } = await loadJoinPolicy();
    const { ports } = createPorts({ policy: requestPolicy });
    const first = await requestToJoin(ports, { organization: 'first', person: 'ada' });
    expect(first).toEqual({
      request: { id: 'request-1', organization: 'first', person: 'ada', state: 'open' },
    });
    expect(ports.happened[0]).toBe('lock organization:first');
    expect(await requestToJoin(ports, { organization: 'first', person: 'ada' })).toEqual(first);
    expect(ports.requests).toHaveLength(1);
  });

  test('is refused where the policy is another, the address is not verified, or the person is a member', async () => {
    const { requestToJoin } = await loadJoinPolicy();
    const automatic = createPorts().ports;
    expect(await requestToJoin(automatic, { organization: 'first', person: 'ada' })).toMatchObject({
      refusal: { error: 'join-request-not-allowed' },
    });
    const { ports } = createPorts({ policy: requestPolicy });
    expect(await requestToJoin(ports, { organization: 'second', person: 'ada' })).toMatchObject({
      refusal: { error: 'join-request-not-allowed' },
    });
    expect(await requestToJoin(ports, { organization: 'first', person: 'eve' })).toMatchObject({
      refusal: { error: 'email-not-verified' },
    });
    expect(await requestToJoin(ports, { organization: 'first', person: 'owen' })).toMatchObject({
      refusal: { error: 'already-a-member' },
    });
    expect(ports.requests).toEqual([]);
  });

  test("an admin's approval adds the person as a member; a refusal adds nobody; either ends the request", async () => {
    const { decideJoinRequest, requestToJoin } = await loadJoinPolicy();
    const { ports, memberships } = createPorts({ policy: requestPolicy });
    await requestToJoin(ports, { organization: 'first', person: 'ada' });
    const decide = (decision: 'approved' | 'refused', person = 'owen') =>
      decideJoinRequest(ports, { organization: 'first', request: 'request-1', decision, person });
    expect(await decide('approved', 'ada')).toMatchObject({ refusal: { error: 'not-permitted' } });
    ports.happened.length = 0;
    expect(await decide('approved')).toMatchObject({ request: { state: 'approved' } });
    expect(ports.happened.slice(0, 2)).toEqual(['lock organization:first', 'read membership owen']);
    expect(memberships).toContainEqual({ organization: 'first', person: 'ada', role: 'member' });
    expect(await decide('refused')).toMatchObject({ refusal: { error: 'join-request-decided' } });
    expect(ports.activity.map(({ action }) => action)).toEqual([
      'join-request.open',
      'member.join',
      'join-request.approve',
    ]);
    const other = await decideJoinRequest(ports, {
      organization: 'second',
      request: 'request-1',
      decision: 'refused',
      person: 'owen',
    });
    expect(other).toMatchObject({ refusal: { error: 'not-permitted' } });
  });

  test('a refusal ends the request and adds nobody; the open requests are listed for an owner or admin only', async () => {
    const { decideJoinRequest, openJoinRequestsOf, requestToJoin } = await loadJoinPolicy();
    const { ports, memberships } = createPorts({ policy: requestPolicy });
    await requestToJoin(ports, { organization: 'first', person: 'ada' });
    const listed = await openJoinRequestsOf(ports, { organization: 'first', person: 'owen' });
    expect(listed).toMatchObject({ requests: [{ id: 'request-1', person: 'ada' }] });
    expect(await openJoinRequestsOf(ports, { organization: 'first', person: 'ada' })).toMatchObject(
      { refusal: { error: 'not-permitted' } },
    );
    const refused = await decideJoinRequest(ports, {
      organization: 'first',
      request: 'request-1',
      decision: 'refused',
      person: 'owen',
    });
    expect(refused).toMatchObject({ request: { state: 'refused' } });
    expect(memberships).toHaveLength(1);
    expect(await openJoinRequestsOf(ports, { organization: 'first', person: 'owen' })).toEqual({
      requests: [],
    });
    const unknown = await decideJoinRequest(ports, {
      organization: 'first',
      request: 'none',
      decision: 'approved',
      person: 'owen',
    });
    expect(unknown).toMatchObject({ refusal: { error: 'join-request-not-found' } });
  });
});

test('[p10] the holder of an address is the organization that holds its domain verified', async () => {
  const { domainHolderOf } = await loadJoinPolicy();
  const { ports } = createPorts();
  expect(await domainHolderOf(ports, `ada@${domain}`)).toBe('first');
  expect(await domainHolderOf(ports, 'ada@other.example')).toBe(undefined);
  expect(await domainHolderOf(ports, 'not an address')).toBe(undefined);
});
