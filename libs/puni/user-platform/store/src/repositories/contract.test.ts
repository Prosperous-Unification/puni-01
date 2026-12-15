import { describe, expect, test } from 'bun:test';
import { rejects } from 'node:assert/strict';
import type { PuniGrant, PuniTarget } from '@puni-monorepo/user-platform-domain';

/** PostgreSQL too where a database the tests may empty is given, as in the gate's postgres part. */
const dialects =
  process.env['PUNI_TEST_POSTGRES_URL'] === undefined
    ? (['sqlite'] as const)
    : (['sqlite', 'postgres'] as const);

const ada = { id: 'ada', name: 'Ada', email: 'ada@people.example', emailVerified: true };
const bob = { id: 'bob', name: 'Bob', email: 'bob@people.example', emailVerified: false };
const first = { id: 'first', name: 'First', slug: 'first' };
const second = { id: 'second', name: 'Second', slug: 'second' };

/** A store that knows two people and two organizations. */
async function openStore(dialect: 'sqlite' | 'postgres') {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { openComposedStore } = await import('./composed-store.test-host');
  const store = await openComposedStore(dialect);
  for (const person of [ada, bob]) await store.people.add(person);
  for (const organization of [first, second]) await store.organizations.add(organization);
  return store;
}

async function loadFailures() {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  return import('../failures');
}

/** What the driver says of a row that a unique index refuses. */
const failsAsDuplicate = (failure: Error) =>
  /unique|duplicate/iu.test(`${failure.message} ${String(failure.cause)}`);

const target = (text: string) => text as PuniTarget;
const at = (time: string) => new Date(`2026-12-14T${time}Z`);

const root = {
  id: 'grant_root',
  kind: 'delegation',
  organization: 'first',
  person: 'ada',
  session: 'session-1',
  agent: 'agent-1',
  client: 'client-1',
  ssoConnection: 'connection-1',
  scopes: ['mcp:read', 'mcp:write'],
  targets: [target('org:first/mcp:demo'), target('org:first')],
  audience: 'https://mcp.example',
  depth: 0,
  authorizedBy: 'consent',
  asThemself: false,
  consentReference: 'consent-1',
  version: 1,
  expiresAt: at('06:00:00.123'),
  idleUntil: at('05:00:00.456'),
  state: 'active',
} as const satisfies PuniGrant;

const selfGrant = {
  id: 'grant_self',
  kind: 'self',
  organization: 'first',
  person: 'ada',
  scopes: [],
  targets: [],
  audience: 'https://auth.example',
  depth: 0,
  asThemself: true,
  version: 1,
  expiresAt: at('06:00:00'),
  idleUntil: at('05:00:00'),
  state: 'active',
} as const satisfies PuniGrant;

describe.each(dialects)('[p10] the repositories of people and organizations: %s', (dialect) => {
  test('find a person by id and by address, whatever its case, and none for another', async () => {
    const { people } = await openStore(dialect);
    expect(await people.byId('ada')).toEqual(ada);
    expect(await people.byEmail('bob@people.example')).toEqual(bob);
    await people.add({ ...ada, id: 'eve', email: 'Eve@People.example' });
    expect((await people.byEmail('eve@people.example'))?.id).toBe('eve');
    expect((await people.byEmail('EVE@people.example'))?.id).toBe('eve');
    expect(await people.byId('nobody')).toBeUndefined();
    expect(await people.byEmail('nobody@people.example')).toBeUndefined();
    await rejects(
      people.add({ ...ada, id: 'ada-2', email: 'ADA@people.example' }),
      failsAsDuplicate,
    );
  });

  test('find an organization by id, and refuse a second of one slug', async () => {
    const { organizations } = await openStore(dialect);
    expect(await organizations.byId('first')).toEqual(first);
    expect(await organizations.byId('none')).toBeUndefined();
    await rejects(organizations.add({ ...first, id: 'third' }), failsAsDuplicate);
  });

  test('keep, change and remove a membership', async () => {
    const { memberships } = await openStore(dialect);
    const key = { organization: 'first', person: 'ada' };
    await memberships.add({ ...key, role: 'member' });
    await memberships.add({ organization: 'second', person: 'ada', role: 'owner' });
    await memberships.add({ organization: 'first', person: 'bob', role: 'member' });
    await memberships.replace({ ...key, role: 'admin' });
    expect(await memberships.byKey(key)).toEqual({ ...key, role: 'admin' });
    const rolesOf = (listed: readonly { organization: string; person: string; role: string }[]) =>
      listed.map(({ organization, person, role }) => [organization, person, role].join(' ')).sort();
    expect(rolesOf(await memberships.ofOrganization('first'))).toEqual([
      'first ada admin',
      'first bob member',
    ]);
    expect(rolesOf(await memberships.ofPerson('ada'))).toEqual([
      'first ada admin',
      'second ada owner',
    ]);
    await rejects(memberships.add({ ...key, role: 'member' }), failsAsDuplicate);

    await memberships.remove(key);
    await memberships.remove(key);
    expect(await memberships.byKey(key)).toBeUndefined();
    expect(rolesOf(await memberships.ofOrganization('first'))).toEqual(['first bob member']);
    const { PuniStoredRowMissing } = await loadFailures();
    await rejects(memberships.replace({ ...key, role: 'owner' }), PuniStoredRowMissing);
  });

  test("list every member, also past the 100 rows better-auth's adapter stops at", async () => {
    const { people, memberships, transactionRunner } = await openStore(dialect);
    await transactionRunner.run(async () => {
      for (let index = 0; index < 101; index += 1) {
        const id = `person-${String(index)}`;
        await people.add({ id, name: id, email: `${id}@people.example`, emailVerified: true });
        await memberships.add({ organization: 'first', person: id, role: 'member' });
      }
    });
    expect(await memberships.ofOrganization('first')).toHaveLength(101);
  });
});

describe.each(dialects)('[p10] the repositories of domains: %s', (dialect) => {
  const claim = { organization: 'first', domain: 'a.example', challenge: 'one' } as const;

  test('keep a claim through its states', async () => {
    const { domainClaims } = await openStore(dialect);
    await domainClaims.add({ ...claim, state: 'pending' });
    expect(await domainClaims.byKey(claim)).toEqual({ ...claim, state: 'pending' });
    expect(await domainClaims.verifiedClaimOf('a.example')).toBeUndefined();

    const missing = { ...claim, state: 'verified', missingSince: at('04:00:00.789') } as const;
    await domainClaims.replace(missing);
    expect(await domainClaims.verifiedClaimOf('a.example')).toEqual(missing);
    expect(await domainClaims.verifiedClaimOf('sub.a.example')).toBeUndefined();
    await domainClaims.replace({ ...claim, state: 'verified' });
    expect((await domainClaims.byKey(claim))?.missingSince).toBeUndefined();

    await domainClaims.add({ ...claim, domain: 'b.example', state: 'lapsed' });
    const domainsOf = (claims: readonly { domain: string }[]) =>
      claims.map(({ domain }) => domain).sort();
    expect(domainsOf(await domainClaims.ofOrganization('first'))).toEqual([
      'a.example',
      'b.example',
    ]);
    expect(await domainClaims.ofOrganization('second')).toEqual([]);
    expect(domainsOf(await domainClaims.verifiedClaims())).toEqual(['a.example']);
  });

  test('refuse to verify a domain another organization holds, or a claim not made', async () => {
    const { domainClaims } = await openStore(dialect);
    await domainClaims.add({ ...claim, state: 'verified' });
    const other = { ...claim, organization: 'second' };
    await domainClaims.add({ ...other, state: 'pending' });
    await rejects(domainClaims.replace({ ...other, state: 'verified' }), failsAsDuplicate);
    expect((await domainClaims.byKey(other))?.state).toBe('pending');
    const { PuniStoredRowMissing } = await loadFailures();
    const unclaimed = { ...claim, domain: 'none.example', state: 'lapsed' } as const;
    await rejects(domainClaims.replace(unclaimed), PuniStoredRowMissing);
  });

  test('set the join policy of a domain, in place of the one it has', async () => {
    const { joinPolicies, transactionRunner } = await openStore(dialect);
    const key = { organization: 'first', domain: 'a.example' };
    expect(await joinPolicies.byKey(key)).toBeUndefined();
    const automatic = { ...key, mode: 'automatic', defaultRole: 'member' } as const;
    await joinPolicies.set(automatic);
    expect(await joinPolicies.byKey(key)).toEqual(automatic);
    await transactionRunner.run(() => joinPolicies.set({ ...key, mode: 'request-to-join' }));
    expect(await joinPolicies.byKey(key)).toEqual({ ...key, mode: 'request-to-join' });
    expect(await joinPolicies.byKey({ ...key, organization: 'second' })).toBeUndefined();
  });

  test('take two first policies of one domain set at once, and keep one', async () => {
    const { joinPolicies, transactionRunner, openConnections } = await openStore(dialect);
    await openConnections(2);
    const key = { organization: 'first', domain: 'a.example' };
    const set = (mode: 'invite-only' | 'request-to-join') =>
      transactionRunner.run(async () => {
        await joinPolicies.byKey(key);
        await joinPolicies.set({ ...key, mode });
        await Bun.sleep(20);
      });
    await Promise.all([set('invite-only'), set('request-to-join')]);
    expect((await joinPolicies.byKey(key))?.mode).toMatch(/^(?:invite-only|request-to-join)$/u);
  });
});

describe.each(dialects)('[p10] the repository of join requests: %s', (dialect) => {
  test('returns a request as it was added, finds it open and writes its decision', async () => {
    const { joinRequests } = await openStore(dialect);
    const request = {
      id: 'request-1',
      organization: 'first',
      person: 'ada',
      state: 'open',
    } as const;
    await joinRequests.add(request);
    expect(await joinRequests.byId('request-1')).toEqual(request);
    expect(await joinRequests.openOf({ organization: 'first', person: 'ada' })).toEqual(request);
    expect(await joinRequests.openOfOrganization('first')).toEqual([request]);
    expect(await joinRequests.openOf({ organization: 'second', person: 'ada' })).toBeUndefined();
    const decidedAt = at('06:00:00');
    await joinRequests.decide({ id: 'request-1', state: 'refused', decidedBy: 'bob', decidedAt });
    const decided = { ...request, state: 'refused', decidedBy: 'bob', decidedAt } as const;
    expect(await joinRequests.byId('request-1')).toEqual(decided);
    expect(await joinRequests.openOf({ organization: 'first', person: 'ada' })).toBeUndefined();
    expect(await joinRequests.openOfOrganization('first')).toEqual([]);
  });

  test('refuse a second open request of one person in one organization, and keep a decided one beside it', async () => {
    const { joinRequests } = await openStore(dialect);
    const request = {
      id: 'request-1',
      organization: 'first',
      person: 'ada',
      state: 'open',
    } as const;
    await joinRequests.add(request);
    await rejects(joinRequests.add({ ...request, id: 'request-2' }), failsAsDuplicate);
    await joinRequests.decide({ id: 'request-1', state: 'approved', decidedBy: 'bob' });
    await joinRequests.add({ ...request, id: 'request-3' });
    expect((await joinRequests.openOf({ organization: 'first', person: 'ada' }))?.id).toBe(
      'request-3',
    );
  });
});

describe.each(dialects)('[p10] the repositories of grants and agents: %s', (dialect) => {
  test('return a grant as it was added, whether all or none of its optional parts are set', async () => {
    const { grants } = await openStore(dialect);
    for (const grant of [root, selfGrant]) {
      await grants.add(grant);
      expect(await grants.byId(grant.id)).toEqual(grant);
    }
    expect(await grants.byId('grant_none')).toBeUndefined();
  });

  test('list the ancestors of a grant from its parent to the root', async () => {
    const { grants } = await openStore(dialect);
    const child = { ...root, id: 'grant_child', parent: root.id, depth: 1 } as const;
    const leaf = { ...root, id: 'grant_leaf', parent: child.id, depth: 2 } as const;
    for (const grant of [root, child, leaf]) await grants.add(grant);
    expect(await grants.ancestorsOf(leaf.id)).toEqual([child, root]);
    expect(await grants.ancestorsOf(root.id)).toEqual([]);
    expect(await grants.ancestorsOf('grant_none')).toEqual([]);
  });

  test('list the active grants of a person, and those right below some of any person', async () => {
    const { grants } = await openStore(dialect);
    const child = { ...root, id: 'grant_child', parent: root.id, depth: 1, person: 'bob' } as const;
    const leaf = { ...root, id: 'grant_leaf', parent: child.id, depth: 2 } as const;
    const ended = { ...leaf, id: 'grant_ended', state: 'revoked' } as const;
    for (const grant of [root, selfGrant, child, leaf, ended]) await grants.add(grant);
    const idsOf = (listed: readonly PuniGrant[]) => listed.map(({ id }) => id).toSorted();
    expect(idsOf(await grants.activeOfPerson('ada'))).toEqual([leaf.id, root.id, selfGrant.id]);
    expect(idsOf(await grants.activeChildrenOf([root.id, child.id]))).toEqual([child.id, leaf.id]);
    expect(await grants.activeChildrenOf([leaf.id])).toEqual([]);
  });

  test('cut a chain short where an ancestor is gone or rows close a circle, which the domain refuses', async () => {
    const { grants } = await openStore(dialect);
    const orphan = { ...root, id: 'grant_orphan', parent: 'grant_gone', depth: 1 } as const;
    const circle = { ...root, id: 'grant_circle', parent: 'grant_circle', depth: 2 } as const;
    await grants.add(orphan);
    await grants.add(circle);
    expect(await grants.ancestorsOf(orphan.id)).toEqual([]);
    expect(await grants.ancestorsOf(circle.id)).toHaveLength(2);
  });

  test('replace a grant only over the version before it, clearing what is left out', async () => {
    const { grants } = await openStore(dialect);
    await grants.add(root);
    const revoked = { ...selfGrant, id: root.id, version: 2, state: 'revoked' } as const;
    expect(await grants.replace(revoked)).toBe('replaced');
    expect(await grants.byId(root.id)).toEqual(revoked);
    expect(await grants.replace(revoked)).toBe('stale');
    expect(await grants.replace({ ...root, version: 4 })).toBe('stale');
    expect(await grants.replace({ ...root, id: 'grant_none', version: 2 })).toBe('stale');
    expect(await grants.byId(root.id)).toEqual(revoked);
  });

  test('let one of two replacements at once through', async () => {
    const { grants, transactionRunner, openConnections } = await openStore(dialect);
    await grants.add(root);
    await openConnections(2);
    const replace = (audience: string) =>
      transactionRunner.run(async () => {
        await grants.byId(root.id);
        const outcome = await grants.replace({ ...root, audience, version: 2 });
        await Bun.sleep(20);
        return outcome;
      });
    const outcomes = await Promise.all([
      replace('https://a.example'),
      replace('https://b.example'),
    ]);
    expect(outcomes.toSorted()).toEqual(['replaced', 'stale']);
    const kept = outcomes[0] === 'replaced' ? 'https://a.example' : 'https://b.example';
    expect((await grants.byId(root.id))?.audience).toBe(kept);
  });

  test('keep an agent, and list those a person owns in an organization', async () => {
    const { agents } = await openStore(dialect);
    const base = { kind: 'ai_agent', organization: 'first' } as const;
    const helper = { ...base, id: 'helper', name: 'Helper', owner: 'ada', blueprint: 'plan' };
    const implicitFor = { person: 'ada', client: 'client-1' };
    const implicit = { ...base, id: 'implicit', name: 'Ada', owner: 'ada', implicitFor };
    const unowned = { ...base, id: 'unowned', name: 'Unowned' };
    const elsewhere = { ...helper, id: 'elsewhere', organization: 'second' };
    for (const agent of [helper, implicit, unowned, elsewhere]) {
      await agents.add(agent);
      expect(await agents.byId(agent.id)).toEqual(agent);
    }
    expect(await agents.byId('none')).toBeUndefined();
    const owned = await agents.ownedBy({ person: 'ada', organization: 'first' });
    expect(owned.map(({ id }) => id).toSorted()).toEqual(['helper', 'implicit']);
    expect(await agents.ownedBy({ person: 'bob', organization: 'first' })).toEqual([]);
  });

  test('keep no principal of an agent they refuse', async () => {
    const { agents, authAdapter } = await openStore(dialect);
    const implicitFor = { person: 'ada', client: 'client-1' };
    const base = { kind: 'ai_agent', name: 'Ada', organization: 'first', implicitFor } as const;
    await agents.add({ ...base, id: 'one' });
    await rejects(agents.add({ ...base, id: 'two' }), failsAsDuplicate);
    expect(await authAdapter.count({ model: 'principal' })).toBe(1);
  });
});

describe.each(dialects)('[p10] a stored row the domain does not know: %s', (dialect) => {
  test('is refused by its table and column, and without its value', async () => {
    const { authAdapter, memberships, agents, grants } = await openStore(dialect);
    const { PuniStoredRowMissing, PuniStoredRowRefused } = await loadFailures();
    const add = (model: string, row: Readonly<Record<string, unknown>>) =>
      // eslint-disable-next-line id-denylist -- better-auth's adapter names the row so
      authAdapter.create({ model, data: { ...row }, forceAllowId: 'id' in row });
    const key = { organization: 'first', person: 'ada' };
    const createdAt = at('04:00:00');
    await add('member', { organizationId: 'first', userId: 'ada', role: 'king', createdAt });
    await rejects(
      memberships.byKey(key),
      (refusal: Error) =>
        refusal instanceof PuniStoredRowRefused &&
        /member.*role/u.test(refusal.message) &&
        !refusal.message.includes('king'),
    );
    await add('grant', { ...root, targets: ['everything'], createdAt });
    await rejects(grants.byId(root.id), PuniStoredRowRefused);
    await add('agent', { id: 'lone', name: 'Lone', organization: 'first' });
    await rejects(agents.byId('lone'), PuniStoredRowMissing);
  });
});
