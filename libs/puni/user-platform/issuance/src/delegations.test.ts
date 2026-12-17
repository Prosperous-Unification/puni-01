import { describe, expect, test } from 'bun:test';
import type {
  PuniGrant,
  PuniGrantId,
  PuniOrganizationRole,
} from '@puni-monorepo/user-platform-domain';
import type { PuniNamedErrorBody } from '@puni-monorepo/user-platform-contracts';
import type { PuniActivity, PuniNewFeedEvent } from '@puni-monorepo/user-platform-ports';

const now = new Date('2026-12-16T10:00:00Z');
const later = new Date('2026-12-17T10:00:00Z');

const root: PuniGrant = {
  id: 'grant_root',
  kind: 'delegation',
  organization: 'org-a',
  person: 'ada',
  agent: 'agent-root',
  client: 'client-1',
  scopes: ['mcp:read'],
  targets: [],
  audience: 'https://mcp.example.test/mcp',
  depth: 0,
  authorizedBy: 'consent',
  asThemself: false,
  consentReference: 'consent-1',
  version: 1,
  expiresAt: later,
  idleUntil: later,
  state: 'active',
};
const child: PuniGrant = {
  ...root,
  id: 'grant_child',
  agent: 'agent-child',
  parent: 'grant_root',
  depth: 1,
  authorizedBy: 'exchange',
  consentReference: undefined,
};
const grandchild: PuniGrant = { ...child, id: 'grant_grandchild', parent: 'grant_child', depth: 2 };
const self: PuniGrant = { ...root, id: 'grant_self', kind: 'self', agent: undefined };

const writes = new Set([
  'grants.replace',
  'refreshTokens.revokeFamiliesOfGrants',
  'organizations.addActivity',
  'eventFeed.append',
]);

/**
 * A revocation's ports in memory: every lock, read and write lands in `steps`, and each write
 * notes whether it ran inside the one transaction.
 */
function openDelegations({
  grants = [root, child, grandchild, self],
  roles = { ada: 'member', bob: 'member', olga: 'admin' },
}: {
  readonly grants?: readonly PuniGrant[];
  readonly roles?: Readonly<Record<string, PuniOrganizationRole>>;
} = {}) {
  const steps: string[] = [];
  const outside: string[] = [];
  let isInside = false;
  const stored = new Map(grants.map((grant) => [grant.id, grant]));
  const activity: PuniActivity[] = [];
  const events: PuniNewFeedEvent[] = [];
  const families = new Set<PuniGrantId>();
  const step = <Answer>(name: string, answer: Answer): Promise<Answer> => {
    steps.push(name);
    if (writes.has(name) && !isInside) outside.push(name);
    return Promise.resolve(answer);
  };
  const ports = {
    transactionRunner: {
      run: async <T>(work: (transaction: unknown) => Promise<T>): Promise<T> => {
        isInside = true;
        try {
          return await work(undefined);
        } finally {
          isInside = false;
        }
      },
    },
    locks: { lock: (key: string) => step(`lock ${key}`, undefined) },
    clock: { now: () => now },
    grants: {
      byId: (id: PuniGrantId) => step('grants.byId', stored.get(id)),
      ancestorsOf: (id: PuniGrantId) => {
        const chain: PuniGrant[] = [];
        let parent = stored.get(id)?.parent;
        while (parent !== undefined) {
          const found = stored.get(parent);
          if (found === undefined) break;
          chain.push(found);
          ({ parent } = found);
        }
        return step('grants.ancestorsOf', chain);
      },
      activeChildrenOf: (parents: readonly PuniGrantId[]) =>
        step(
          'grants.activeChildrenOf',
          [...stored.values()].filter(
            ({ parent, state }) =>
              parent !== undefined && parents.includes(parent) && state === 'active',
          ),
        ),
      replace: (grant: PuniGrant) => {
        stored.set(grant.id, grant);
        return step('grants.replace', 'replaced' as const);
      },
      activeOfPerson: (person: string) =>
        step(
          'grants.activeOfPerson',
          [...stored.values()].filter(
            (grant) => grant.person === person && grant.state === 'active',
          ),
        ),
      activeOfOrganization: (organization: string) =>
        step(
          'grants.activeOfOrganization',
          [...stored.values()].filter(
            (grant) => grant.organization === organization && grant.state === 'active',
          ),
        ),
      useOf: () => step('grants.useOf', { madeAt: now, lastUsedAt: now }),
    },
    agents: {
      byId: (id: string) =>
        step('agents.byId', {
          id,
          kind: 'ai_agent' as const,
          name: `name of ${id}`,
          organization: 'org-a',
        }),
    },
    memberships: {
      byKey: ({
        organization,
        person,
      }: {
        readonly organization: string;
        readonly person: string;
      }) => {
        const role = roles[person];
        return step('memberships.byKey', role && { organization, person, role });
      },
    },
    organizations: {
      addActivity: (row: PuniActivity) => {
        activity.push(row);
        return step('organizations.addActivity', undefined);
      },
    },
    refreshTokens: {
      revokeFamiliesOfGrants: (ids: readonly PuniGrantId[]) => {
        for (const id of ids) families.add(id);
        return step('refreshTokens.revokeFamiliesOfGrants', undefined);
      },
    },
    eventFeed: {
      append: (event: PuniNewFeedEvent) => {
        events.push(event);
        return step('eventFeed.append', 1);
      },
    },
  };
  return { ports, steps, outside, stored, activity, events, families };
}

type Delegations = ReturnType<typeof openDelegations>;

async function revokeAs(
  { ports }: Delegations,
  person: string,
  grant: PuniGrantId,
  organization = 'org-a',
) {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { revokeDelegation } = await import('./delegations');
  return revokeDelegation(ports, { organization, grant, person, session: `session-of-${person}` });
}

const notFound = expect.objectContaining({
  error: 'delegation-not-found',
}) as PuniNamedErrorBody;

describe('[p10] revoking a delegation', () => {
  test('takes organization:<id> of the grant, then grant-tree:<id of the root>, before it reads the descendants, and appends its event after both', async () => {
    const delegations = openDelegations();
    expect(await revokeAs(delegations, 'ada', 'grant_child')).toEqual({
      revoked: ['grant_child', 'grant_grandchild'],
    });
    const { steps } = delegations;
    const locks = steps.filter((name) => name.startsWith('lock '));
    expect(locks).toEqual(['lock organization:org-a', 'lock grant-tree:grant_root']);
    const treeLocked = steps.indexOf('lock grant-tree:grant_root');
    expect(steps.indexOf('lock organization:org-a')).toBeLessThan(treeLocked);
    expect(steps.indexOf('grants.activeChildrenOf')).toBeGreaterThan(treeLocked);
    expect(steps.indexOf('memberships.byKey')).toBeGreaterThan(treeLocked);
    expect(steps.findIndex((name) => writes.has(name))).toBeGreaterThan(treeLocked);
    expect(steps.filter((name) => writes.has(name))).toEqual([
      'grants.replace',
      'grants.replace',
      'refreshTokens.revokeFamiliesOfGrants',
      'organizations.addActivity',
      'eventFeed.append',
      'eventFeed.append',
    ]);
  });

  test('revokes the tree, its families and logs it, with a grant-revoked event on the organization and the person, all in one transaction', async () => {
    const delegations = openDelegations();
    expect(await revokeAs(delegations, 'olga', 'grant_root')).toEqual({
      revoked: ['grant_root', 'grant_child', 'grant_grandchild'],
    });
    expect(delegations.outside).toEqual([]);
    expect([...delegations.stored.values()].map(({ id, state }) => [id, state])).toEqual([
      ['grant_root', 'revoked'],
      ['grant_child', 'revoked'],
      ['grant_grandchild', 'revoked'],
      ['grant_self', 'active'],
    ]);
    expect([...delegations.families]).toEqual(['grant_root', 'grant_child', 'grant_grandchild']);
    expect(delegations.activity).toEqual([
      expect.objectContaining({
        organization: 'org-a',
        actor: { kind: 'person', id: 'olga' },
        session: 'session-of-olga',
        action: 'delegation.revoke',
        target: 'grant:grant_root',
      }) as PuniActivity,
    ]);
    const payload = { grants: ['grant_root', 'grant_child', 'grant_grandchild'] };
    expect(delegations.events).toEqual([
      { topic: 'org:org-a/delegations', kind: 'grant-revoked', payload },
      { topic: 'person:ada/delegations', kind: 'grant-revoked', payload },
    ]);
  });

  test("refuses alike another member's delegation, one of another organization, a self grant and an unknown id, and writes nothing", async () => {
    const delegations = openDelegations();
    expect(await revokeAs(delegations, 'bob', 'grant_root')).toEqual({ refusal: notFound });
    expect(await revokeAs(delegations, 'olga', 'grant_root', 'org-b')).toEqual({
      refusal: notFound,
    });
    expect(await revokeAs(delegations, 'ada', 'grant_self')).toEqual({ refusal: notFound });
    expect(await revokeAs(delegations, 'ada', 'grant_unknown')).toEqual({ refusal: notFound });
    const left = openDelegations({ roles: {} });
    expect(await revokeAs(left, 'ada', 'grant_root')).toEqual({ refusal: notFound });
    for (const { steps } of [delegations, left]) {
      expect(steps.filter((name) => writes.has(name))).toEqual([]);
    }
  });

  test('of one revoked already revokes nothing, logs nothing and appends no event', async () => {
    const delegations = openDelegations({ grants: [{ ...root, state: 'revoked' }] });
    expect(await revokeAs(delegations, 'ada', 'grant_root')).toEqual({ revoked: [] });
    expect(delegations.steps.filter((name) => writes.has(name))).toEqual([]);
  });
});

describe('[p10] seeing delegations', () => {
  test('a person sees their own in every organization, with agent, client and chain, and no self grant', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { delegationsOfPerson } = await import('./delegations');
    const elsewhere = { ...root, id: 'grant_elsewhere' as const, organization: 'org-b' };
    const { ports } = openDelegations({ grants: [root, child, self, elsewhere] });
    const seen = await delegationsOfPerson(ports, { person: 'ada' });
    expect(seen.map(({ id, organization, chain }) => [id, organization, chain])).toEqual([
      ['grant_root', 'org-a', []],
      ['grant_child', 'org-a', ['grant_root']],
      ['grant_elsewhere', 'org-b', []],
    ]);
    expect(seen[1]).toMatchObject({
      agent: { id: 'agent-child', name: 'name of agent-child' },
      client: 'client-1',
      scopes: ['mcp:read'],
      createdAt: now,
      expiresAt: later,
    });
    expect(await delegationsOfPerson(ports, { person: 'bob' })).toEqual([]);
  });

  test("an owner or admin sees the organization's; a member is refused by name", async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { delegationsOfOrganization } = await import('./delegations');
    const { ports } = openDelegations();
    const seen = await delegationsOfOrganization(ports, { organization: 'org-a', person: 'olga' });
    expect('delegations' in seen && seen.delegations.map(({ id }) => id)).toEqual([
      'grant_root',
      'grant_child',
      'grant_grandchild',
    ]);
    expect(
      await delegationsOfOrganization(ports, { organization: 'org-a', person: 'bob' }),
    ).toEqual({
      refusal: expect.objectContaining({ error: 'not-permitted' }) as PuniNamedErrorBody,
    });
  });
});
