import { describe, expect, test } from 'bun:test';
import { rejects } from 'node:assert/strict';
import type { PuniLinkIntent, PuniSession } from '@puni-monorepo/user-platform-ports';
import type { PuniLinkReturn, PuniLinkStartPorts } from './index';

const now = new Date('2026-12-14T06:00:00Z');
const later = new Date('2026-12-14T06:05:00Z');
const asked = {
  id: 'intent-1',
  person: 'ada',
  session: 'session-1' as string | undefined,
  connection: 'connection-1',
  signInNumber: 3 as number | undefined,
};
/** Ada signed in again two minutes before the request. */
const adaSession: PuniSession = {
  id: 'session-1',
  person: 'ada',
  expiresAt: later,
  reauthenticatedAt: new Date('2026-12-14T05:58:00Z'),
};
const adaIntent: PuniLinkIntent = {
  id: 'intent-1',
  person: 'ada',
  session: 'session-1',
  connection: 'connection-1',
  createdAt: now,
  expiresAt: later,
};
const organizations: Readonly<Record<string, string>> = {
  'connection-1': 'first',
  'connection-2': 'second',
};

interface World {
  readonly sessions?: readonly PuniSession[];
  readonly intents?: readonly PuniLinkIntent[];
  /** The members of `first`. */
  readonly members?: readonly string[];
  /** The rollout of `first`, which holds people.example. */
  readonly rollout?: 'off' | 'available' | 'enforced';
  /** The number Ada's sign-ins were last ended with. */
  readonly ended?: number;
  /** The connections Ada has an identity of. */
  readonly identities?: readonly string[];
}

/** Ports over memory, with the open intents and the steps taken. Ada is a member of `first`. */
function openMemory({
  sessions = [adaSession],
  intents = [],
  members = ['ada'],
  rollout = 'off',
  ended = 1,
  identities = [],
}: World = {}) {
  const steps: string[] = [];
  const open = new Map(intents.map((intent) => [intent.id, intent]));
  const ports: PuniLinkStartPorts = {
    clock: { now: () => now },
    locks: {
      lock: (key) => {
        steps.push(`lock ${key}`);
        return Promise.resolve();
      },
    },
    transactionRunner: { run: (work) => work(undefined) },
    ssoConnections: {
      byId: (id) => {
        const organization = organizations[id];
        return Promise.resolve(organization === undefined ? undefined : { id, organization });
      },
    },
    domainClaims: {
      verifiedClaimOf: (domain) =>
        Promise.resolve({ organization: 'first', domain, challenge: 'c', state: 'verified' }),
    },
    people: {
      byId: (id) =>
        Promise.resolve({ id, name: 'Ada', email: 'ada@people.example', emailVerified: true }),
    },
    sessions: { byId: (id) => Promise.resolve(sessions.find((session) => session.id === id)) },
    memberships: {
      byKey: ({ organization, person }) =>
        Promise.resolve(
          organization === 'first' && members.includes(person)
            ? { organization, person, role: 'member' }
            : undefined,
        ),
    },
    rollouts: {
      stateOf: (organization) => Promise.resolve(organization === 'first' ? rollout : 'off'),
    },
    signInCounter: { endedOf: () => Promise.resolve(ended) },
    linkedMethods: {
      ofPerson: () =>
        Promise.resolve(
          identities.map((provider) => ({ id: provider, provider, subject: 'subject-1' })),
        ),
    },
    linkIntents: {
      add: (intent) => {
        steps.push(`add ${intent.id}`);
        open.set(intent.id, intent);
        return Promise.resolve();
      },
      byId: (id) => Promise.resolve(open.get(id)),
      remove: (id) => {
        steps.push(`remove ${id}`);
        open.delete(id);
        return Promise.resolve();
      },
      recordAuthnRequest: ({ id, authnRequest }) => {
        const intent = open.get(id);
        if (intent === undefined) return Promise.resolve('ended');
        open.set(id, { ...intent, authnRequest });
        return Promise.resolve('recorded');
      },
      spend: () => Promise.reject(new Error('a start spends no intent')),
    },
  };
  return { ports, steps, open };
}

describe('[p10] the start of a link', () => {
  async function start(
    world: World = {},
    changes: Partial<typeof asked> = {},
    startSignIn?: (open: Map<string, PuniLinkIntent>) => Promise<string | undefined>,
  ) {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { startLink } = await import('./index');
    const memory = openMemory(world);
    const started: string[] = [];
    const answer = startLink(memory.ports, { ...asked, ...changes }, async (intent) => {
      started.push(intent);
      return { started: 'page', authnRequest: await startSignIn?.(memory.open) };
    });
    return { ...memory, started, answer };
  }

  test('makes an intent for ten minutes, under the locks of all it rests on', async () => {
    const { answer, open, started, steps } = await start();
    expect(await answer).toEqual({ started: 'page' });
    expect(started).toEqual(['intent-1']);
    expect([...open.values()]).toEqual([
      { ...adaIntent, expiresAt: new Date('2026-12-14T06:10:00Z') },
    ]);
    expect(steps).toEqual([
      'lock organization:first',
      'lock person:ada',
      'lock session:session-1',
      'add intent-1',
    ]);
  });

  test('records the AuthnRequest the browser leaves with', async () => {
    const { answer, open } = await start({}, {}, () => Promise.resolve('request-1'));
    expect(await answer).toEqual({ started: 'page' });
    expect(open.get('intent-1')?.authnRequest).toBe('request-1');
  });

  test('is refused where its intent ended before the AuthnRequest was recorded', async () => {
    const { answer } = await start({}, {}, (open) => {
      open.clear();
      return Promise.resolve('request-1');
    });
    expect(await answer).toMatchObject({ refusal: { error: 'session-required' } });
  });

  test('that fails leaves no open intent', async () => {
    const failure = new Error('no sign-in page');
    const { answer, open, steps } = await start({}, {}, () => Promise.reject(failure));
    await rejects(answer, failure);
    expect(steps.at(-1)).toBe('remove intent-1');
    expect([...open]).toEqual([]);
  });

  test.each([
    ['an unknown connection', { connection: 'connection-9' }, 'sso-connection-not-found'],
    ['a person who is no member', { connection: 'connection-2' }, 'sso-connection-not-found'],
    ['a session that ended', { session: 'session-9' }, 'session-required'],
    ['a session of another person', { session: 'session-2' }, 'session-required'],
    ['a session past its end', { session: 'session-3' }, 'session-required'],
  ])('is refused for %s', async (_name, changes, error) => {
    const sessions = [
      adaSession,
      { ...adaSession, id: 'session-2', person: 'bob' },
      { ...adaSession, id: 'session-3', expiresAt: now },
    ];
    const { answer, open, started } = await start({ sessions }, changes);
    expect(await answer).toMatchObject({ refusal: { error } });
    expect([[...open], started]).toEqual([[], []]);
  });

  test.each([
    ['with a password', ['credential'], 'off', ['password', 'sign-in']],
    ['without a password', [], 'off', ['sign-in']],
    ['at a domain whose organization enforces SSO', ['credential'], 'enforced', ['sign-in']],
  ] as const)(
    'makes none, under the session lock, for a session that did not just re-authenticate, and names the ways %s',
    async (_name, identities, rollout, ways) => {
      for (const reauthenticatedAt of [undefined, new Date('2026-12-14T05:49:59Z'), later]) {
        const sessions = [{ ...adaSession, reauthenticatedAt }];
        const { answer, open, started, steps } = await start({ sessions, identities, rollout });
        // The refusal's type names no ways, which the answer carries beside its name.
        expect((await answer) as unknown).toEqual({
          refusal: {
            error: 'reauthentication-required',
            error_description: expect.any(String) as string,
            ways,
          },
        });
        expect([[...open], started, steps.at(-1)]).toEqual([[], [], 'lock session:session-1']);
      }
    },
  );

  test('makes none for a session that another provider made, before the connection is looked for', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { createLinkIntent } = await import('./link-intents');
    const sessions = [{ ...adaSession, ssoConnection: 'connection-2' }];
    for (const connection of ['connection-1', 'connection-9']) {
      const { ports, open, steps } = openMemory({ sessions });
      const refusal = await createLinkIntent(ports, { ...asked, connection });
      expect(refusal?.error).toBe('sso-session-confined');
      expect([[...open], steps]).toEqual([[], []]);
    }
  });
});

describe('[p10] an intent of the link-only sign-in, which has no session', () => {
  const sessionless = { ...asked, session: undefined };

  async function create(world: World, changes: Partial<typeof asked> = {}) {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { createLinkIntent } = await import('./link-intents');
    const memory = openMemory({ sessions: [], ...world });
    const refusal = await createLinkIntent(memory.ports, { ...sessionless, ...changes });
    return { ...memory, refusal };
  }

  test('is made for a member, under the organization and then the person, without a session', async () => {
    const { refusal, open, steps } = await create({});
    expect(refusal).toBeUndefined();
    expect([...open.values()]).toEqual([
      { ...adaIntent, session: undefined, expiresAt: new Date('2026-12-14T06:10:00Z') },
    ]);
    expect(steps).toEqual(['lock organization:first', 'lock person:ada', 'add intent-1']);
  });

  test('is made for one who is no member, whose own address is at a domain the organization holds while it enforces SSO', async () => {
    expect((await create({ members: [], rollout: 'enforced' })).refusal).toBeUndefined();
    for (const rollout of ['off', 'available'] as const) {
      const { refusal, open } = await create({ members: [], rollout });
      expect([refusal?.error, open.size]).toEqual(['sso-connection-not-found', 0]);
    }
  });

  test('stands in for no membership where it has a session', async () => {
    const { refusal } = await create(
      { members: [], rollout: 'enforced', sessions: [adaSession] },
      {
        session: 'session-1',
      },
    );
    expect(refusal?.error).toBe('sso-connection-not-found');
  });

  test('is refused by name to a person with an identity of the connection already', async () => {
    for (const members of [['ada'], []]) {
      const { refusal, open } = await create({
        members,
        rollout: 'enforced',
        identities: ['connection-1'],
      });
      expect([refusal?.error, open.size]).toEqual(['sso-identity-linked-already', 0]);
    }
    expect((await create({ identities: ['connection-2'] })).refusal).toBeUndefined();
  });

  test.each([
    ['without a session', undefined],
    ['from a session', 'session-1'],
  ])(
    'writes nothing %s where the sign-ins ended after the request began, or it read no number',
    async (_name, session) => {
      for (const [ended, signInNumber] of [
        [4, 3],
        [1, undefined],
      ] as const) {
        const { refusal, open } = await create(
          { ended, sessions: [adaSession] },
          { session, signInNumber },
        );
        expect([refusal?.error, open.size]).toEqual(['sign-in-ended', 0]);
      }
    },
  );
});

describe('[p10] the return of a link, before its AuthnRequest is spent', () => {
  const sent: PuniLinkIntent = { ...adaIntent, authnRequest: 'request-1' };
  const sessionless = { ...sent, session: undefined };
  const own: PuniLinkReturn = {
    intent: 'intent-1',
    authnRequest: 'request-1',
    isStartingBrowser: true,
    browserSession: { id: 'session-1', person: 'ada' },
  };
  const bobBrowser = { id: 'session-2', person: 'bob' };

  async function judge(intent: PuniLinkIntent, changes: Partial<PuniLinkReturn>) {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { linkReturnRefusal } = await import('./index');
    return linkReturnRefusal(openMemory({ intents: [intent] }).ports, { ...own, ...changes });
  }

  test.each([
    ['in the browser of its session', sent, { isStartingBrowser: false }],
    ['without a session, in the browser that left', sessionless, { browserSession: undefined }],
    ['without a session, in that browser with its person signed in', sessionless, {}],
  ])('is let through %s', async (_name, intent, changes) => {
    expect(await judge(intent, changes)).toBeUndefined();
  });

  test.each([
    ['whose intent is gone', sent, { intent: 'intent-2' }],
    ['to another AuthnRequest', sent, { authnRequest: 'request-2' }],
    ["in another person's browser", sent, { browserSession: bobBrowser }],
    ['where nobody is signed in', sent, { browserSession: undefined }],
    ['without a session, in another browser', sessionless, { isStartingBrowser: false }],
    ['without a session, where another signed in', sessionless, { browserSession: bobBrowser }],
  ])('is refused %s', async (_name, intent, changes) => {
    expect(await judge(intent, changes)).toEqual({
      error: 'sso-link-intent-ended',
      error_description: expect.any(String) as string,
    });
  });
});
