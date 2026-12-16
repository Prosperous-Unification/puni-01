import { describe, expect, test } from 'bun:test';
import type {
  PuniActivity,
  PuniLinkPrompt,
  PuniRollout,
  PuniSession,
} from '@puni-monorepo/user-platform-ports';
import type { PuniReauthenticationPorts, PuniRolloutPorts } from './index';

const now = new Date('2026-12-16T12:00:00Z');
const inDays = (days: number) => new Date(now.getTime() + days * 86_400_000);
const connections: Readonly<Record<string, string>> = {
  'connection-1': 'first',
  'connection-2': 'second',
};
const passwordSession: PuniSession = { id: 'password', person: 'ada', expiresAt: inDays(1) };
const ssoSession: PuniSession = { ...passwordSession, id: 'sso', ssoConnection: 'connection-1' };
const foreignSession: PuniSession = { ...ssoSession, id: 'foreign', ssoConnection: 'connection-2' };

interface World {
  readonly rollout?: PuniRollout | undefined;
  readonly roles?: Readonly<Record<string, 'owner' | 'admin' | 'member'>>;
  readonly prompts?: readonly PuniLinkPrompt[];
  /** The providers each person has an identity of. */
  readonly identities?: Readonly<Record<string, readonly string[]>>;
  /** The state of the rollout of `first`, which holds people.example, as enforcement reads it. */
  readonly enforced?: boolean;
}

/** Ports over memory, with the steps taken. Ada is an admin of `first`, Bob a member. */
function openMemory({
  rollout,
  roles = { ada: 'admin', bob: 'member' },
  prompts = [],
  identities = { ada: ['credential'], bob: ['credential'] },
  enforced = false,
}: World = {}) {
  const steps: string[] = [];
  const log: PuniActivity[] = [];
  const stored = new Map(rollout ? [[rollout.organization, rollout]] : []);
  const postponed = new Map(prompts.map((prompt) => [prompt.person, prompt]));
  const sessions = new Map(
    [passwordSession, ssoSession, foreignSession].map((session) => [session.id, session]),
  );
  const step = <Value>(name: string, value: Value) => {
    steps.push(name);
    return Promise.resolve(value);
  };
  const ports: PuniRolloutPorts & PuniReauthenticationPorts = {
    clock: { now: () => now },
    locks: { lock: (key) => step(`lock ${key}`, undefined) },
    transactionRunner: { run: (work) => work(undefined) },
    people: {
      byId: (id) =>
        Promise.resolve({ id, name: id, email: `${id}@people.example`, emailVerified: true }),
    },
    memberships: {
      byKey: ({ organization, person }) => {
        const role = organization === 'first' ? roles[person] : undefined;
        return step(`read member ${person}`, role && { organization, person, role });
      },
      ofOrganization: (organization) =>
        Promise.resolve(
          Object.entries(roles).map(([person, role]) => ({ organization, person, role })),
        ),
      ofPerson: (person) =>
        Promise.resolve(roles[person] ? [{ organization: 'first', person, role: 'member' }] : []),
    },
    sessions: {
      byId: (id) => step(`read session ${id}`, sessions.get(id)),
      markReauthenticated: ({ id, at }) => {
        const found = sessions.get(id);
        if (found === undefined) return step(`mark ${id}`, 'ended' as const);
        sessions.set(id, { ...found, reauthenticatedAt: at });
        return step(`mark ${id}`, 'marked' as const);
      },
    },
    ssoConnections: {
      byId: (id) => {
        const organization = connections[id];
        return Promise.resolve(organization === undefined ? undefined : { id, organization });
      },
      idsOfOrganization: (organization) =>
        Promise.resolve(Object.keys(connections).filter((id) => connections[id] === organization)),
    },
    domainClaims: {
      verifiedClaimOf: (domain) =>
        Promise.resolve({ organization: 'first', domain, challenge: 'c', state: 'verified' }),
    },
    rollouts: { stateOf: () => Promise.resolve(enforced ? 'enforced' : 'available') },
    linkedMethods: {
      ofPerson: (person) =>
        Promise.resolve(
          (identities[person] ?? []).map((provider) => ({ id: provider, provider, subject: 's' })),
        ),
    },
    rolloutSettings: {
      byOrganization: (organization) => step('read rollout', stored.get(organization)),
      save: (changed) => {
        stored.set(changed.organization, changed);
        return step(`save ${changed.state}`, undefined);
      },
      listWithGraceDates: () => Promise.resolve([...stored.values()]),
    },
    linkPrompts: {
      byKey: ({ person }) => Promise.resolve(postponed.get(person)),
      postpone: (prompt) => {
        postponed.set(prompt.person, prompt);
        return step(`postpone ${prompt.person}`, undefined);
      },
      removeOfOrganization: () => {
        postponed.clear();
        return step('remove prompts', undefined);
      },
    },
    organizations: {
      addActivity: (activity) => {
        log.push(activity);
        return step(`log ${activity.action}`, undefined);
      },
    },
    limitPasswordSignIn: () => step('count', { outcome: 'admitted' as const }),
    feedEvents: {
      queue: ({ topic, kind, payload }) =>
        step(`queue ${kind} ${topic} ${JSON.stringify(payload)}`, undefined),
    },
  };
  return { ports, steps, log, stored, postponed, sessions };
}

const asked = { organization: 'first', person: 'ada', session: 'sso' };
const available: PuniRollout = { organization: 'first', state: 'available' };

describe('[p10] a move of the rollout', () => {
  test('from off to available takes the organization first, and records the admin’s own SSO sign-in and a log row', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { moveRollout } = await import('./index');
    const { ports, steps, log, stored } = openMemory();
    expect(await moveRollout(ports, { ...asked, state: 'available' })).toEqual({
      rollout: { organization: 'first', state: 'available' },
    });
    expect(steps).toEqual([
      'lock organization:first',
      'read member ada',
      'read rollout',
      'read session sso',
      'save available',
      'log rollout.moved',
    ]);
    expect(stored.get('first')).toEqual({
      ...available,
      openingAdmin: 'ada',
      openingConnection: 'connection-1',
      openingSignInAt: undefined,
    });
    expect(log.map(({ summary }) => summary)).toEqual([
      'moved the SSO rollout from off to available',
    ]);
  });

  test.each([
    ['straight to enforced', { state: 'enforced' }, {}, 'rollout-step-skipped'],
    ['from a session made by a password', { session: 'password' }, {}, 'sso-sign-in-required'],
    ['by a member', { person: 'bob' }, {}, 'not-permitted'],
    [
      "from a session of another organization's connection",
      { session: 'foreign' },
      {},
      'sso-sign-in-required',
    ],
  ] as const)('from off is refused %s, and writes nothing', async (_name, change, world, error) => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { moveRollout } = await import('./index');
    const { ports, log, stored } = openMemory(world);
    const answer = await moveRollout(ports, { ...asked, state: 'available', ...change });
    expect(answer).toMatchObject({ refusal: { error } });
    expect([log, [...stored]]).toEqual([[], []]);
  });

  test('from available to off forgets the grace date and the postponements; to the same state it writes nothing', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { moveRollout } = await import('./index');
    const rollout = { ...available, graceDate: inDays(3) };
    const prompts = [{ organization: 'first', person: 'bob', postponedAt: now }];
    const { ports, log, stored, postponed } = openMemory({ rollout, prompts });
    expect(await moveRollout(ports, { ...asked, state: 'available' })).toEqual({
      rollout: { organization: 'first', state: 'available', graceDate: inDays(3).toISOString() },
    });
    expect(log).toEqual([]);
    expect(await moveRollout(ports, { ...asked, state: 'off' })).toEqual({
      rollout: { organization: 'first', state: 'off' },
    });
    expect([stored.get('first'), postponed.size]).toEqual([
      { organization: 'first', state: 'off' },
      0,
    ]);
    expect(log.map(({ action }) => action)).toEqual(['rollout.moved']);
  });
});

describe('[p10] the grace date', () => {
  test('is set under the organization’s lock while SSO is available, with a log row', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { setGraceDate } = await import('./index');
    const { ports, steps, log } = openMemory({ rollout: available });
    const answer = await setGraceDate(ports, { ...asked, graceDate: inDays(7) });
    expect(answer).toEqual({ rollout: { ...available, graceDate: inDays(7).toISOString() } });
    expect(steps.slice(0, 3)).toEqual([
      'lock organization:first',
      'read member ada',
      'read rollout',
    ]);
    expect(log.map(({ action }) => action)).toEqual(['rollout.grace-date-set']);
  });

  test.each([
    ['while SSO is off', undefined, inDays(7), 'rollout-not-available'],
    ['for a date that is past', available, inDays(-1), 'grace-date-past'],
  ])('is refused %s', async (_name, rollout, graceDate, error) => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { setGraceDate } = await import('./index');
    const { ports, log } = openMemory({ rollout });
    expect(await setGraceDate(ports, { ...asked, graceDate })).toMatchObject({
      refusal: { error },
    });
    expect(log).toEqual([]);
  });
});

describe('[p10] the link prompt', () => {
  test('asks an unlinked member while SSO is available, through the connection the admin opened it by, until they link or postpone', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { linkPromptsOf, postponeLinkPrompt } = await import('./index');
    const rollout = { ...available, openingConnection: 'connection-1', graceDate: inDays(5) };
    const prompt = {
      organization: 'first',
      connection: 'connection-1',
      graceDate: inDays(5).toISOString(),
    };
    const { ports, steps } = openMemory({ rollout });
    expect(await linkPromptsOf(ports, { person: 'bob' })).toEqual([prompt]);
    const linked = openMemory({ rollout, identities: { bob: ['credential', 'connection-1'] } });
    expect(await linkPromptsOf(linked.ports, { person: 'bob' })).toEqual([]);
    expect(await linkPromptsOf(openMemory().ports, { person: 'bob' })).toEqual([]);

    steps.length = 0;
    expect(await postponeLinkPrompt(ports, { organization: 'first', person: 'bob' })).toEqual({
      postponedAt: now,
    });
    expect(steps).toEqual([
      'lock organization:first',
      'read member bob',
      'read rollout',
      'postpone bob',
      'queue linked-state-changed org:first/members {"person":"bob"}',
    ]);
    expect(await linkPromptsOf(ports, { person: 'bob' })).toEqual([]);
  });

  test.each([
    ['by one who is no member', available, 'carl', 'not-a-member'],
    ['while SSO is off', undefined, 'bob', 'rollout-not-available'],
    [
      'once the grace date is past',
      { ...available, graceDate: inDays(-1) },
      'bob',
      'grace-date-past',
    ],
  ])('is not postponed %s', async (_name, rollout, person, error) => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { postponeLinkPrompt } = await import('./index');
    const { ports, postponed, steps } = openMemory({ rollout });
    const answer = await postponeLinkPrompt(ports, { organization: 'first', person });
    expect(answer).toMatchObject({ refusal: { error } });
    expect(postponed.size).toBe(0);
    expect(steps.filter((taken) => taken.startsWith('queue'))).toEqual([]);
  });
});

describe('[p10] a re-authentication by password', () => {
  async function reauthenticate(world: World, session = 'password', isRight = true) {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { reauthenticateByPassword } = await import('./index');
    const memory = openMemory(world);
    const checked: string[] = [];
    const answer = await reauthenticateByPassword(
      memory.ports,
      { person: 'ada', session, ip: '192.0.2.1' },
      () => {
        checked.push('checked');
        return Promise.resolve(isRight);
      },
    );
    return { ...memory, answer, checked };
  }

  test('stamps the session under its lock where the password is right', async () => {
    const { answer, steps, sessions } = await reauthenticate({});
    expect(answer).toEqual({ reauthenticatedAt: now });
    expect(steps.slice(-3)).toEqual([
      'lock session:password',
      'read session password',
      'mark password',
    ]);
    expect(sessions.get('password')?.reauthenticatedAt).toEqual(now);
  });

  test('a wrong password counts and stamps nothing', async () => {
    const { answer, steps, sessions } = await reauthenticate({}, 'password', false);
    expect(answer).toMatchObject({ refusal: { error: 'invalid-password' } });
    expect(steps).toContain('count');
    expect(sessions.get('password')?.reauthenticatedAt).toBeUndefined();
  });

  test.each([
    ['at a domain whose organization enforces SSO', { enforced: true }, ['sign-in']],
    ['for one without a password', { identities: { ada: ['connection-1'] } }, ['sign-in']],
  ])('asks %s for a new sign-in, without checking the password', async (_name, world, ways) => {
    const { answer, checked } = await reauthenticate(world);
    expect(answer as unknown).toEqual({
      refusal: {
        error: 'reauthentication-required',
        error_description: expect.any(String) as string,
        ways,
      },
    });
    expect(checked).toEqual([]);
  });

  test('refuses a session that another organization’s identity provider made before anything else', async () => {
    const { answer, checked, steps } = await reauthenticate({}, 'sso');
    // Ada's address is at people.example, which `first` holds, so her own provider's session passes.
    expect(answer).toEqual({ reauthenticatedAt: now });
    const foreign = openMemory();
    foreign.sessions.set('sso', { ...ssoSession, ssoConnection: 'connection-2' });
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { reauthenticateByPassword } = await import('./index');
    const refused = await reauthenticateByPassword(
      foreign.ports,
      { person: 'ada', session: 'sso', ip: '192.0.2.1' },
      () => Promise.resolve(true),
    );
    expect(refused).toMatchObject({ refusal: { error: 'sso-session-confined' } });
    expect(foreign.steps).not.toContain('count');
    expect([checked.length, steps.includes('count')]).toEqual([1, true]);
  });
});

describe('[p10] the start of a prompted link', () => {
  test('refuses a confined session by name before it reads the rollout', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { startPromptedLink } = await import('./index');
    const memory = openMemory({ rollout: available });
    memory.sessions.set('sso', { ...ssoSession, ssoConnection: 'connection-2' });
    const ports = {
      ...memory.ports,
      signInCounter: { endedOf: () => Promise.resolve(0) },
      linkIntents: {
        add: () => Promise.reject(new Error('no intent is made')),
        byId: () => Promise.resolve(undefined),
        remove: () => Promise.resolve(),
        recordAuthnRequest: () => Promise.resolve('ended' as const),
        spend: () => Promise.resolve('ended' as const),
      },
    };
    const answer = await startPromptedLink(
      ports,
      { id: 'intent-1', person: 'ada', session: 'sso', organization: 'first', signInNumber: 1 },
      () => Promise.reject(new Error('no sign-in starts')),
    );
    expect(answer).toMatchObject({ refusal: { error: 'sso-session-confined' } });
    expect(memory.steps).not.toContain('read rollout');
  });
});
