import { describe, expect, test } from 'bun:test';
import { rejects } from 'node:assert/strict';
import type { PuniLinkIntent, PuniPerson, PuniSession } from '@puni-monorepo/user-platform-ports';
import type { PuniLinkStartPorts, PuniSsoResolverPorts, PuniSsoSignIn } from './index';

const now = new Date('2026-12-14T06:00:00Z');
const later = new Date('2026-12-14T06:05:00Z');

const ada: PuniPerson = {
  id: 'ada',
  name: 'Ada',
  email: 'ada@people.example',
  emailVerified: true,
};
const adaSession: PuniSession = { id: 'session-1', person: 'ada', expiresAt: later };
const adaIntent: PuniLinkIntent = {
  id: 'intent-1',
  person: 'ada',
  session: 'session-1',
  connection: 'connection-1',
  createdAt: now,
  expiresAt: later,
};
/** Someone new at the organization's domain, in a browser where nobody is signed in. */
const newcomer: PuniSsoSignIn = {
  connection: 'connection-1',
  subject: 'subject-1',
  email: 'New@People.example',
  isEmailDenied: false,
  browserSession: undefined,
};
const adaBrowser = { id: 'session-1', person: 'ada' };
/** Ada's link as it comes back to her browser, with an identity nobody has. */
const linking: PuniSsoSignIn = { ...newcomer, intent: 'intent-1', browserSession: adaBrowser };
const refused = (error: string) =>
  ({ outcome: 'refused', error, reason: expect.any(String) as string }) as const;

interface World {
  /** The linked person of each subject of `connection-1`. */
  readonly linked?: Readonly<Record<string, string>>;
  /** The members of the organization `first`. */
  readonly members?: readonly string[];
  readonly sessions?: readonly PuniSession[];
  readonly intents?: readonly PuniLinkIntent[];
  /** Which organization holds each domain. */
  readonly domains?: Readonly<Record<string, string>>;
}

/** Ports over memory, with the open intents and the steps taken. */
function openMemory({
  linked = {},
  members = ['ada'],
  sessions = [adaSession],
  intents = [],
  domains = { 'people.example': 'first', 'other.example': 'second' },
}: World = {}) {
  const steps: string[] = [];
  const open = new Map(intents.map((intent) => [intent.id, intent]));
  const ports: PuniSsoResolverPorts & PuniLinkStartPorts = {
    clock: { now: () => now },
    locks: {
      lock: (key) => {
        steps.push(`lock ${key}`);
        return Promise.resolve();
      },
    },
    transactionRunner: { run: (work) => work(undefined) },
    ssoConnections: {
      byId: (id) =>
        Promise.resolve(id === 'connection-1' ? { id, organization: 'first' } : undefined),
    },
    domainClaims: {
      verifiedClaimOf: (domain) => {
        const organization = domains[domain];
        return Promise.resolve(
          organization === undefined
            ? undefined
            : { organization, domain, challenge: 'challenge-1', state: 'verified' },
        );
      },
    },
    linkedIdentities: {
      personOf: ({ connection, subject }) =>
        Promise.resolve(connection === 'connection-1' ? linked[subject] : undefined),
    },
    people: {
      byEmail: (email) => {
        steps.push(`read ${email}`);
        return Promise.resolve(email === ada.email ? ada : undefined);
      },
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
      spend: ({ id, connection, now: time }) => {
        steps.push(`spend ${id}`);
        const intent = open.get(id);
        if (intent?.connection !== connection || intent.expiresAt <= time) {
          return Promise.resolve('ended');
        }
        open.delete(id);
        return Promise.resolve('spent');
      },
    },
  };
  return {
    ports,
    steps,
    open,
    resolve: async (signIn: PuniSsoSignIn) => {
      // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
      const { resolveSsoUser } = await import('./index');
      return resolveSsoUser(ports, signIn);
    },
  };
}

describe('[p10] the SSO resolver', () => {
  test('creates a person whose address nobody has, at a verified domain of the organization', async () => {
    const { resolve, steps } = openMemory();
    expect(await resolve(newcomer)).toEqual({ outcome: 'create' });
    expect(steps).toEqual(['lock email:new@people.example', 'read new@people.example']);
  });

  test.each([
    ['no organization holds', 'eve@elsewhere.example'],
    ['another organization holds', 'eve@other.example'],
    ['is below one it holds', 'eve@sub.people.example'],
    ['cannot be read', 'eve@elsewhere.example@people.example'],
  ])('refuses an address whose domain %s, of a linked person too', async (_domain, email) => {
    const { resolve, steps } = openMemory({ linked: { 'subject-1': 'ada' }, intents: [adaIntent] });
    const signIn = { ...newcomer, email };
    expect(await resolve(signIn)).toEqual(refused('sso-email-outside-domains'));
    expect(await resolve({ ...signIn, subject: 'subject-2', intent: 'intent-1' })).toEqual(
      refused('sso-email-outside-domains'),
    );
    expect(steps).not.toContain('spend intent-1');
  });

  test('signs a linked person in by their subject, whatever address is reported', async () => {
    const { resolve } = openMemory({ linked: { 'subject-1': 'bob' } });
    const bob = { outcome: 'link', person: 'bob' } as const;
    expect(await resolve(newcomer)).toEqual(bob);
    expect(await resolve({ ...newcomer, email: ada.email })).toEqual(bob);
    expect(await resolve({ ...newcomer, isEmailDenied: true })).toEqual(bob);
  });

  test('refuses an address the provider denies, where it would create an account or is of one', async () => {
    const { resolve } = openMemory();
    for (const email of [newcomer.email, ada.email]) {
      const refusal = await resolve({ ...newcomer, email, isEmailDenied: true });
      expect(refusal).toEqual(refused('sso-email-not-verified'));
      expect(refusal).toMatchObject({
        reason: expect.stringContaining('administrator must mark it verified there') as string,
      });
    }
  });

  test('refuses the address of an account that is not linked, in any case, and links by intent', async () => {
    const { resolve } = openMemory({ intents: [adaIntent] });
    const signIn = { ...newcomer, email: 'ADA@people.example' };
    const refusal = await resolve(signIn);
    expect(refusal).toEqual(refused('sso-account-not-linked'));
    expect(refusal).toMatchObject({
      reason: expect.stringContaining('sign in the old way and link') as string,
    });
    const own = { ...linking, email: signIn.email };
    expect(await resolve(own)).toEqual({ outcome: 'link', person: 'ada' });
    expect(await resolve(own)).toEqual(refused('sso-link-intent-ended'));
  });

  test('links by intent an address the provider denies, and an identity linked to its person already', async () => {
    for (const linked of [{}, { 'subject-1': 'ada' }]) {
      const { resolve, open } = openMemory({ intents: [adaIntent], linked });
      const signIn = { ...linking, isEmailDenied: true };
      expect(await resolve(signIn)).toEqual({ outcome: 'link', person: 'ada' });
      expect([...open]).toEqual([]);
    }
  });

  test('takes the locks of the address, the person and the session before it spends an intent', async () => {
    const { resolve, steps } = openMemory({ intents: [adaIntent] });
    await resolve(linking);
    expect(steps).toEqual([
      'lock email:new@people.example',
      'read new@people.example',
      'lock person:ada',
      'lock session:session-1',
      'spend intent-1',
    ]);
  });

  const bobBrowser = { id: 'session-2', person: 'bob' };
  const sessionless = { ...adaIntent, session: undefined };
  const ended: readonly (readonly [string, World, Partial<PuniSsoSignIn>?])[] = [
    ['is unknown', { intents: [] }],
    ['has expired', { intents: [{ ...adaIntent, expiresAt: now }] }],
    ['is for another connection', { intents: [{ ...adaIntent, connection: 'connection-2' }] }],
    ['lost its session', { sessions: [] }],
    ['has a session past its end', { sessions: [{ ...adaSession, expiresAt: now }] }],
    ['has the session of another person', { sessions: [{ ...adaSession, person: 'bob' }] }],
    ['comes back where another person is signed in', {}, { browserSession: bobBrowser }],
    ['comes back where nobody is signed in', {}, { browserSession: undefined }],
    [
      'comes back where its person has another session',
      {},
      { browserSession: { ...adaBrowser, id: 'session-3' } },
    ],
    [
      'was made without a session and comes back where another person is signed in',
      { intents: [sessionless] },
      { browserSession: bobBrowser },
    ],
    ['is of a person who left the organization', { members: [] }],
    [
      'is of one who left, with an identity of theirs',
      { members: [], linked: { 'subject-1': 'ada' } },
    ],
  ];
  test.each(ended)(
    'never falls back to creating where the intent %s',
    async (_name, world, changes = {}) => {
      const { resolve, open } = openMemory({ intents: [adaIntent], ...world });
      expect(await resolve({ ...linking, ...changes })).toEqual(refused('sso-link-intent-ended'));
      expect(open.size).toBe(world.intents?.length ?? 1);
    },
  );

  test('refuses an intent for the address or the identity of another person, before it is spent', async () => {
    const bobs = openMemory({ intents: [adaIntent], linked: { 'subject-1': 'bob' } });
    expect(await bobs.resolve(linking)).toEqual(refused('sso-identity-linked-elsewhere'));
    const intent = { ...adaIntent, person: 'bob', session: 'session-2' };
    const session = { ...adaSession, id: 'session-2', person: 'bob' };
    const world = { intents: [intent], sessions: [session], members: ['ada', 'bob'] };
    const ofAda = openMemory(world);
    const signIn = { ...linking, email: ada.email, browserSession: bobBrowser };
    expect(await ofAda.resolve(signIn)).toEqual(refused('sso-email-of-another-account'));
    for (const { open, steps } of [bobs, ofAda]) {
      expect(open.size).toBe(1);
      expect(steps).not.toContain('spend intent-1');
    }
  });

  test('links by an intent made without a session, where nobody or its person is signed in', async () => {
    for (const browserSession of [undefined, { ...adaBrowser, id: 'session-3' }]) {
      const { resolve } = openMemory({ intents: [sessionless], sessions: [] });
      expect(await resolve({ ...linking, browserSession })).toEqual({
        outcome: 'link',
        person: 'ada',
      });
    }
  });

  test('fails by name on a connection that is not there', async () => {
    const { resolve } = openMemory();
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { PuniSsoConnectionMissing } = await import('./index');
    await rejects(
      resolve({ ...newcomer, connection: 'connection-9' }),
      (failure: Error) =>
        failure instanceof PuniSsoConnectionMissing && failure.message.includes('connection-9'),
    );
  });
});

describe('[p10] the start of a link', () => {
  const asked = { id: 'intent-1', person: 'ada', session: 'session-1', connection: 'connection-1' };

  async function start(world: World, changes: Partial<typeof asked> = {}, failure?: Error) {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { startLink } = await import('./index');
    const memory = openMemory(world);
    const started: string[] = [];
    const answer = startLink(memory.ports, { ...asked, ...changes }, (intent) => {
      started.push(intent);
      return failure === undefined ? Promise.resolve('page') : Promise.reject(failure);
    });
    return { ...memory, started, answer };
  }

  test('makes an intent for ten minutes, under the locks of all it rests on', async () => {
    const { answer, open, started, steps } = await start({});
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

  test('that fails leaves no open intent', async () => {
    const failure = new Error('no sign-in page');
    const { answer, open, steps } = await start({}, {}, failure);
    await rejects(answer, failure);
    expect(steps.at(-1)).toBe('remove intent-1');
    expect([...open]).toEqual([]);
  });

  test.each([
    ['an unknown connection', { connection: 'connection-9' }, 'sso-connection-not-found'],
    ['a person who is no member', { person: 'bob' }, 'sso-connection-not-found'],
    ['a session that ended', { session: 'session-9' }, 'session-required'],
  ])('is refused for %s', async (_name, changes, error) => {
    const { answer, open, started } = await start({}, changes);
    expect(await answer).toMatchObject({ refusal: { error } });
    expect([[...open], started]).toEqual([[], []]);
  });
});
