import { describe, expect, test } from 'bun:test';
import { rejects } from 'node:assert/strict';
import type { PuniLinkIntent, PuniSession } from '@puni-monorepo/user-platform-ports';
import type { PuniLinkReturn, PuniLinkStartPorts } from './index';

const now = new Date('2026-12-14T06:00:00Z');
const later = new Date('2026-12-14T06:05:00Z');
const asked = { id: 'intent-1', person: 'ada', session: 'session-1', connection: 'connection-1' };
const adaSession: PuniSession = { id: 'session-1', person: 'ada', expiresAt: later };
const adaIntent: PuniLinkIntent = { ...asked, createdAt: now, expiresAt: later };
const organizations: Readonly<Record<string, string>> = {
  'connection-1': 'first',
  'connection-2': 'second',
};

interface World {
  readonly sessions?: readonly PuniSession[];
  readonly intents?: readonly PuniLinkIntent[];
}

/** Ports over memory, with the open intents and the steps taken. Ada is a member of `first`. */
function openMemory({ sessions = [adaSession], intents = [] }: World = {}) {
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
          organization === 'first' && person === 'ada'
            ? { organization, person, role: 'member' }
            : undefined,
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
      { ...asked, createdAt: now, expiresAt: new Date('2026-12-14T06:10:00Z') },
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
