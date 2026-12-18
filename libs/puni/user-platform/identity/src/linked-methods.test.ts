import { describe, expect, test } from 'bun:test';
import type { PuniLinkedMethod, PuniRolloutState } from '@puni-monorepo/user-platform-ports';
import type { PuniSsoLinkPorts, PuniUnlinkPorts } from './linked-methods';

interface World {
  email: string;
  organizations: string[];
  /** The organization that holds each verified domain. */
  domains: Record<string, string>;
  connections: Record<string, string>;
  rollouts: Record<string, PuniRolloutState>;
  methods: PuniLinkedMethod[];
  /** Each session, with the provider and subject of the method that made it. */
  sessions: Record<string, { provider: string; subject: string; ssoConnection?: string }>;
  counter: number;
  signInsEnded: number;
  /** The feed events queued, each as its kind, topic and person. */
  events: string[];
}

const ada = (): World => ({
  email: 'ada@people.example',
  organizations: ['second', 'first'],
  domains: {},
  connections: {},
  rollouts: {},
  methods: [
    { id: 'account-1', provider: 'credential', subject: 'ada' },
    { id: 'account-2', provider: 'google', subject: 'g-1' },
  ],
  sessions: {
    'session-3': { provider: 'google', subject: 'g-1' },
    'session-1': { provider: 'google', subject: 'g-1' },
    'session-2': { provider: 'credential', subject: 'ada' },
  },
  counter: 6,
  signInsEnded: 0,
  events: [],
});

/** Ports over memory, in which a run that rejects is undone; `onStep` may change the world first. */
function openMemory(start: World, onStep: (step: string, world: World) => void = () => undefined) {
  let world = start;
  const steps: string[] = [];
  const take = <T>(step: string, answer: () => T): Promise<T> => {
    steps.push(step);
    onStep(step, world);
    return Promise.resolve().then(answer);
  };
  const ports: PuniUnlinkPorts = {
    transactionRunner: {
      async run(work) {
        const before = structuredClone(world);
        try {
          return await work(undefined);
        } catch (cause) {
          steps.push('roll back');
          world = { ...before, organizations: world.organizations };
          throw cause;
        }
      },
    },
    locks: { lock: (key) => take(`lock ${key}`, () => undefined) },
    people: {
      byId: (id) => Promise.resolve({ id, name: 'Ada', email: world.email, emailVerified: true }),
    },
    memberships: {
      ofPerson: (person) =>
        Promise.resolve(
          world.organizations.map((organization) => ({ organization, person, role: 'member' })),
        ),
    },
    domainClaims: {
      verifiedClaimOf: (domain) => {
        const organization = world.domains[domain];
        const claim = { domain, challenge: 'c', state: 'verified' } as const;
        return Promise.resolve(organization === undefined ? undefined : { ...claim, organization });
      },
    },
    sessions: {
      byId: (id) => {
        const found = world.sessions[id];
        const expiresAt = new Date('2026-12-16T00:00:00Z');
        const session = { id, person: 'ada', expiresAt, ssoConnection: found?.ssoConnection };
        return Promise.resolve(found === undefined ? undefined : session);
      },
    },
    ssoConnections: {
      byId: (id) => {
        const organization = world.connections[id];
        return Promise.resolve(organization === undefined ? undefined : { id, organization });
      },
      idsOfOrganization: (organization) =>
        Promise.resolve(
          Object.keys(world.connections).filter((id) => world.connections[id] === organization),
        ),
    },
    rollouts: { stateOf: (organization) => Promise.resolve(world.rollouts[organization] ?? 'off') },
    linkedMethods: {
      ofPerson: () => take('count the methods', () => world.methods),
      sessionsMadeBy: (_person, { provider, subject }) =>
        Promise.resolve(
          Object.entries(world.sessions)
            .filter(([, made]) => made.provider === provider && made.subject === subject)
            .map(([id]) => id),
        ),
    },
    signInCounter: {
      raise: () => take('raise the counter', () => (world.counter += 1)),
      recordEnd: ({ signInNumber }) =>
        take('write the person', () => {
          world.signInsEnded = signInNumber;
          return 'recorded' as const;
        }),
    },
    waysIn: {
      remove: (kind, ids) =>
        take(`remove ${kind}`, () => {
          if (kind === 'accounts') world.methods = world.methods.filter((m) => !ids.includes(m.id));
          if (kind === 'sessions') {
            world.sessions = Object.fromEntries(
              Object.entries(world.sessions).filter(([id]) => !ids.includes(id)),
            );
          }
        }),
      removeLinkIntentsOf: () => take('remove link intents', () => undefined),
    },
    feedEvents: {
      queue: ({ topic, kind, payload }) =>
        take(`queue ${kind} ${topic}`, () => {
          world.events.push(`${kind} ${topic} ${JSON.stringify(payload)}`);
        }),
    },
  };
  return { ports, steps, read: () => world };
}

async function unlink(ports: PuniUnlinkPorts, method: string, session = 'session-2') {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { unlinkMethod } = await import('./linked-methods');
  return unlinkMethod(ports, { person: 'ada', session, method });
}

/** Ada's address is at a domain of `enforcing`, which has the connections `sso-a` and `sso-b`. */
const atEnforcingDomain = (): World => ({
  ...ada(),
  email: 'ada@enforcing.example',
  organizations: [],
  domains: { 'enforcing.example': 'enforcing' },
  connections: { 'sso-a': 'enforcing', 'sso-b': 'enforcing' },
  rollouts: { enforcing: 'enforced' },
  methods: [
    { id: 'account-1', provider: 'credential', subject: 'ada' },
    { id: 'account-a', provider: 'sso-a', subject: 'a-1' },
    { id: 'account-b', provider: 'sso-b', subject: 'b-1' },
  ],
});

describe('[p10] unlinking a sign-in method', () => {
  test('locks the organizations, the person, the sessions it ends and the counter, then counts', async () => {
    const { ports, steps, read } = openMemory({
      ...ada(),
      domains: { 'people.example': 'third' },
    });
    expect(await unlink(ports, 'account-2')).toEqual({
      endedSessions: ['session-1', 'session-3'],
    });
    expect(steps).toEqual([
      'lock organization:first',
      'lock organization:second',
      'lock organization:third',
      'lock person:ada',
      'count the methods',
      'lock session:session-1',
      'lock session:session-3',
      'raise the counter',
      'write the person',
      'count the methods',
      'remove accounts',
      'remove sessions',
      'remove link intents',
    ]);
    expect(read()).toMatchObject({
      methods: [{ id: 'account-1' }],
      sessions: { 'session-2': { provider: 'credential' } },
      counter: 7,
      signInsEnded: 7,
    });
  });

  test('keeps the last method, rolls back the counter it raised and removes nothing', async () => {
    const one = {
      ...ada(),
      methods: [{ id: 'account-1', provider: 'credential', subject: 'ada' }],
    };
    const { ports, steps, read } = openMemory(structuredClone(one));
    expect(await unlink(ports, 'account-1')).toMatchObject({ refusal: { error: 'last-method' } });
    expect(steps).toContain('roll back');
    expect(read()).toEqual(one);
  });

  test('counts again under the counter, so a method gone meanwhile is found', async () => {
    const { ports, read } = openMemory(ada(), (step, world) => {
      if (step === 'raise the counter') world.methods = world.methods.slice(0, 1);
    });
    expect(await unlink(ports, 'account-1')).toMatchObject({ refusal: { error: 'last-method' } });
    expect(read().methods).toHaveLength(2);
  });

  test('begins again where the person joined an organization before it held them', async () => {
    let isJoined = false;
    const { ports, steps } = openMemory(ada(), (step, world) => {
      if (step !== 'lock person:ada' || isJoined) return;
      isJoined = true;
      world.organizations.push('zeta');
    });
    expect(await unlink(ports, 'account-2')).toMatchObject({
      endedSessions: ['session-1', 'session-3'],
    });
    expect(steps.filter((step) => step.startsWith('lock organization'))).toEqual([
      'lock organization:first',
      'lock organization:second',
      'lock organization:first',
      'lock organization:second',
      'lock organization:zeta',
    ]);
  });

  test('refuses an unknown method and a session confined to another organization', async () => {
    const { ports } = openMemory({
      ...ada(),
      connections: { elsewhere: 'other' },
      sessions: {
        'session-2': { provider: 'elsewhere', subject: 's', ssoConnection: 'elsewhere' },
      },
    });
    expect(await unlink(ports, 'account-1')).toMatchObject({
      refusal: { error: 'sso-session-confined' },
    });
    const plain = openMemory(ada());
    expect(await unlink(plain.ports, 'account-9')).toMatchObject({
      refusal: { error: 'method-not-found' },
    });
  });

  test("keeps a member's only identity of an enforcing organization, and frees it where SSO is only available", async () => {
    const member = (state: PuniRolloutState): World => ({
      ...ada(),
      organizations: ['first'],
      connections: { 'sso-a': 'first', 'sso-b': 'first' },
      rollouts: { first: state },
      methods: [
        { id: 'account-1', provider: 'credential', subject: 'ada' },
        { id: 'account-a', provider: 'sso-a', subject: 'a-1' },
      ],
    });
    const enforced = openMemory(member('enforced'));
    expect(await unlink(enforced.ports, 'account-a')).toMatchObject({
      refusal: { error: 'sso-identity-required' },
    });
    expect(await unlink(enforced.ports, 'account-1')).toEqual({ endedSessions: ['session-2'] });

    const second = { id: 'account-b', provider: 'sso-b', subject: 'b-1' };
    const both = openMemory({
      ...member('enforced'),
      methods: [...member('enforced').methods, second],
    });
    expect(await unlink(both.ports, 'account-a')).toMatchObject({ endedSessions: [] });
    const available = openMemory(member('available'));
    expect(await unlink(available.ports, 'account-a')).toMatchObject({ endedSessions: [] });
  });

  test('keeps the last identity of each connection of the enforcing organization that holds the domain, member or not', async () => {
    const { ports, read } = openMemory(atEnforcingDomain());
    for (const method of ['account-a', 'account-b']) {
      expect(await unlink(ports, method)).toMatchObject({
        refusal: { error: 'sso-identity-required' },
      });
    }
    expect(await unlink(ports, 'account-1')).toEqual({ endedSessions: ['session-2'] });
    expect(read().methods.map(({ id }) => id)).toEqual(['account-a', 'account-b']);

    const another = { id: 'account-a2', provider: 'sso-a', subject: 'a-2' };
    const twice = openMemory({
      ...atEnforcingDomain(),
      methods: [...atEnforcingDomain().methods, another],
    });
    expect(await unlink(twice.ports, 'account-a')).toMatchObject({ endedSessions: [] });
    const lapsed = openMemory({ ...atEnforcingDomain(), rollouts: { enforcing: 'available' } });
    expect(await unlink(lapsed.ports, 'account-a')).toMatchObject({ endedSessions: [] });
  });

  test("tells each joined organization whose connection the method was of the member's linked state, after every lock", async () => {
    const { ports, steps, read } = openMemory({
      ...ada(),
      organizations: ['second', 'first'],
      connections: { 'sso-a': 'first', 'sso-c': 'third' },
      rollouts: { first: 'available' },
      methods: [...ada().methods, { id: 'account-a', provider: 'sso-a', subject: 'a-1' }],
    });
    expect(await unlink(ports, 'account-a')).toEqual({ endedSessions: [] });
    expect(read().events).toEqual(['linked-state-changed org:first/members {"person":"ada"}']);
    const queued = steps.indexOf('queue linked-state-changed org:first/members');
    const lastLock = steps.findLastIndex((step) => step.startsWith('lock '));
    expect([queued > lastLock, queued > steps.indexOf('raise the counter')]).toEqual([true, true]);
  });

  test('tells nobody of an unlink that is refused or of a method of no organization', async () => {
    const enforced = openMemory({
      ...ada(),
      organizations: ['first'],
      connections: { 'sso-a': 'first' },
      rollouts: { first: 'enforced' },
      methods: [...ada().methods, { id: 'account-a', provider: 'sso-a', subject: 'a-1' }],
    });
    expect(await unlink(enforced.ports, 'account-a')).toMatchObject({
      refusal: { error: 'sso-identity-required' },
    });
    expect(enforced.read().events).toEqual([]);
    const social = openMemory({ ...ada(), connections: { 'sso-a': 'first' } });
    expect(await unlink(social.ports, 'account-2')).toMatchObject({
      endedSessions: ['session-1', 'session-3'],
    });
    expect(social.read().events).toEqual([]);
  });
});

describe("[p10] an SSO sign-in's first link", () => {
  const linking = (methods: PuniLinkedMethod[], member = true) => {
    const events: string[] = [];
    const ports: PuniSsoLinkPorts = {
      ssoConnections: {
        byId: (id) => Promise.resolve(id === 'sso-a' ? { id, organization: 'first' } : undefined),
      },
      memberships: {
        byKey: ({ organization, person }) =>
          Promise.resolve(member ? { organization, person, role: 'member' as const } : undefined),
      },
      linkedMethods: { ofPerson: () => Promise.resolve(methods) },
      feedEvents: {
        queue: ({ topic, kind, payload }) => {
          events.push(`${kind} ${topic} ${JSON.stringify(payload)}`);
          return Promise.resolve();
        },
      },
    };
    return { ports, events };
  };

  test("tells the connection's organization of its member's linked state, and only the first time", async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { tellSsoLink } = await import('./index');
    const asked = { person: 'ada', connection: 'sso-a' };
    const first = linking([]);
    await tellSsoLink(first.ports, asked);
    expect(first.events).toEqual(['linked-state-changed org:first/members {"person":"ada"}']);
    const again = linking([{ id: 'account-a', provider: 'sso-a', subject: 'a-1' }]);
    await tellSsoLink(again.ports, asked);
    const stranger = linking([], false);
    await tellSsoLink(stranger.ports, asked);
    const unknown = linking([]);
    await tellSsoLink(unknown.ports, { person: 'ada', connection: 'sso-gone' });
    expect([again.events, stranger.events, unknown.events]).toEqual([[], [], []]);
  });
});
