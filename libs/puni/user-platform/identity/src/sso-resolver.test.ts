import { describe, expect, test } from 'bun:test';
import { rejects } from 'node:assert/strict';
import type { PuniLinkIntent, PuniPerson, PuniSession } from '@puni-monorepo/user-platform-ports';
import type { PuniSsoResolverPorts, PuniSsoSignIn } from './index';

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
  signedClaims: { sub: 'subject-1', employee: 'external-1' },
  isEmailDenied: false,
  browserSession: undefined,
  isStartingBrowser: true,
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
  /** What `connection-1` says of its directory. */
  readonly pairing?: { readonly externalIdClaim?: string; readonly scimConnection?: string };
  /** Who is provisioned under each external id of `scim-1`, or `changed`. */
  readonly provisioned?: Readonly<Record<string, string>>;
  /** Whether anybody proved Ada's address; `proven-meanwhile` where it is so once her lock is taken. */
  readonly adaProof?: 'verified' | 'never-verified' | 'proven-meanwhile';
  /** The rollout of `first`. */
  readonly rollout?: 'off' | 'available' | 'enforced';
  /** The connections Ada has an identity of. */
  readonly identities?: readonly string[];
}

/** Ports over memory, with the open intents and the steps taken. */
function openMemory({
  linked = {},
  members = ['ada'],
  sessions = [adaSession],
  intents = [],
  domains = { 'people.example': 'first', 'other.example': 'second' },
  pairing = {},
  provisioned = {},
  adaProof = 'verified',
  rollout = 'off',
  identities = [],
}: World = {}) {
  const steps: string[] = [];
  let isAdaVerified = adaProof === 'verified';
  let counter = 6;
  const open = new Map(intents.map((intent) => [intent.id, intent]));
  const ports: PuniSsoResolverPorts = {
    clock: { now: () => now },
    locks: {
      lock: (key) => {
        steps.push(`lock ${key}`);
        if (key === 'person:ada' && adaProof === 'proven-meanwhile') isAdaVerified = true;
        return Promise.resolve();
      },
    },
    transactionRunner: { run: (work) => work(undefined) },
    feedEvents: {
      queue: (event) => {
        steps.push(`queue ${event.kind} ${event.topic}`);
        return Promise.resolve();
      },
    },
    ssoConnections: {
      byId: (id) =>
        Promise.resolve(
          id === 'connection-1' ? { id, organization: 'first', ...pairing } : undefined,
        ),
      idsOfOrganization: () => Promise.resolve([]),
    },
    rollouts: {
      stateOf: (organization) => Promise.resolve(organization === 'first' ? rollout : 'off'),
    },
    linkedMethods: {
      ofPerson: () =>
        Promise.resolve(
          identities.map((provider) => ({ id: provider, provider, subject: 'subject-9' })),
        ),
    },
    grants: {
      activeOfPerson: () => Promise.resolve([]),
      activeChildrenOf: () => Promise.resolve([]),
      ancestorsOf: () => Promise.resolve([]),
      replace: () => Promise.reject(new Error('Ada has no grant to revoke')),
    },
    signInCounter: {
      read: () => Promise.resolve(counter),
      raise: () => {
        steps.push('raise the counter');
        return Promise.resolve((counter += 1));
      },
      endedOf: () => Promise.resolve(0),
      recordEnd: ({ among, marksVerified }) => {
        if (among === 'never-verified' && isAdaVerified) return Promise.resolve('unmatched');
        steps.push('write the person');
        if (marksVerified) isAdaVerified = true;
        return Promise.resolve('recorded');
      },
    },
    waysIn: {
      ofPerson: () =>
        Promise.resolve({
          accounts: [{ id: 'account-1', provider: 'credential' }],
          passkeys: [],
          sessions: ['session-1'],
          linkIntents: [],
        }),
      remove: (kind) => {
        steps.push(`remove ${kind}`);
        return Promise.resolve();
      },
      removeLinkIntentsOf: () => {
        steps.push('remove link intents');
        return Promise.resolve();
      },
    },
    applyJoinPolicy: ({ person, organization }) => {
      steps.push(`join ${person} to ${organization}`);
      return Promise.resolve();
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
    scimLinks: {
      acquire: ({ scimConnection, externalId }) => {
        steps.push(`acquire ${scimConnection} ${externalId}`);
        const person = provisioned[externalId];
        if (person === undefined) return Promise.resolve({ outcome: 'missing' });
        if (person === 'changed') return Promise.resolve({ outcome: 'changed' });
        return Promise.resolve({ outcome: 'acquired', person });
      },
    },
    people: {
      byEmail: (email) => {
        steps.push(`read ${email}`);
        return Promise.resolve(
          email === ada.email ? { ...ada, emailVerified: isAdaVerified } : undefined,
        );
      },
      byId: (id) =>
        Promise.resolve(id === 'ada' ? { ...ada, emailVerified: isAdaVerified } : undefined),
    },
    sessions: { byId: (id) => Promise.resolve(sessions.find((session) => session.id === id)) },
    memberships: {
      byKey: ({ organization, person }) =>
        Promise.resolve(
          organization === 'first' && members.includes(person)
            ? { organization, person, role: 'member' }
            : undefined,
        ),
      ofPerson: (person) =>
        Promise.resolve(
          members.includes(person) ? [{ organization: 'first', person, role: 'member' }] : [],
        ),
    },
    linkIntents: {
      add: () => Promise.reject(new Error('a sign-in makes no intent')),
      byId: (id) => Promise.resolve(open.get(id)),
      remove: () => Promise.reject(new Error('a sign-in only spends an intent')),
      recordAuthnRequest: () => Promise.reject(new Error('a sign-in records no AuthnRequest')),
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
  test('creates a person whose address nobody has, at a verified domain of the organization, holding the organization after the address', async () => {
    const { resolve, steps } = openMemory();
    expect(await resolve(newcomer)).toEqual({ outcome: 'create' });
    expect(steps).toEqual([
      'lock email:new@people.example',
      'read new@people.example',
      'lock organization:first',
    ]);
  });

  test('holds no organization where it signs a linked, provisioned or refused person in, or links by an intent', async () => {
    const isOrganizationLocked = (steps: readonly string[]) =>
      steps.some((step) => step.startsWith('lock organization:'));
    const linkedOnes = openMemory({ linked: { 'subject-1': 'bob' } });
    expect(await linkedOnes.resolve(newcomer)).toEqual({ outcome: 'link', person: 'bob' });
    const provisioned = openMemory({
      pairing: { externalIdClaim: 'employee', scimConnection: 'scim-1' },
      provisioned: { 'external-1': 'bob' },
    });
    expect(await provisioned.resolve(newcomer)).toEqual({ outcome: 'link', person: 'bob' });
    const taken = openMemory();
    expect(await taken.resolve({ ...newcomer, email: ada.email })).toEqual(
      refused('sso-account-not-linked'),
    );
    const intended = openMemory({ intents: [adaIntent] });
    expect(await intended.resolve(linking)).toEqual({ outcome: 'link', person: 'ada' });
    for (const { steps } of [linkedOnes, provisioned, taken, intended]) {
      expect(isOrganizationLocked(steps)).toBe(false);
    }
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
  const sent = { ...adaIntent, authnRequest: 'request-1' };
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
    [
      'was made without a session and comes back in another browser than left',
      { intents: [sessionless] },
      { browserSession: undefined, isStartingBrowser: false },
    ],
    ['went out with an AuthnRequest and comes back with none', { intents: [sent] }],
    [
      'went out with an AuthnRequest and comes back with another',
      { intents: [sent] },
      { authnRequest: 'request-2' },
    ],
    ['went out with none and comes back with one', {}, { authnRequest: 'request-1' }],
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

  test('links by the response to the AuthnRequest the intent went out with', async () => {
    const { resolve } = openMemory({ intents: [sent] });
    const signIn = { ...linking, isStartingBrowser: false, authnRequest: 'request-1' };
    expect(await resolve(signIn)).toEqual({ outcome: 'link', person: 'ada' });
  });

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

  const pairing = { externalIdClaim: 'employee', scimConnection: 'scim-1' };

  test('signs in whom the directory provisioned, whatever address is reported, without its lock', async () => {
    const { resolve, steps } = openMemory({ pairing, provisioned: { 'external-1': 'bob' } });
    for (const signIn of [newcomer, { ...newcomer, email: ada.email, isEmailDenied: true }]) {
      expect(await resolve(signIn)).toEqual({ outcome: 'link', person: 'bob' });
    }
    expect(steps.filter((step) => step.startsWith('lock'))).toEqual([]);
    const outside = { ...newcomer, email: 'bob@elsewhere.example' };
    expect(await resolve(outside)).toEqual(refused('sso-email-outside-domains'));
  });

  test('asks for the SCIM link before it locks the address, and not for a linked subject', async () => {
    const { resolve, steps } = openMemory({ pairing });
    expect(await resolve(newcomer)).toEqual({ outcome: 'create' });
    expect(steps).toEqual([
      'acquire scim-1 external-1',
      'lock email:new@people.example',
      'read new@people.example',
      'lock organization:first',
    ]);
    const known = openMemory({ pairing, linked: { 'subject-1': 'ada' } });
    expect(await known.resolve(newcomer)).toEqual({ outcome: 'link', person: 'ada' });
    expect(known.steps).not.toContain('acquire scim-1 external-1');
  });

  test.each([
    ['the connection names no claim', { scimConnection: 'scim-1' }, {}],
    ['the connection is paired with no directory', { externalIdClaim: 'employee' }, {}],
    ['the provider says nothing', pairing, { signedClaims: {} }],
    ['the provider says no text', pairing, { signedClaims: { employee: 1 } }],
    ['the provider says an empty text', pairing, { signedClaims: { employee: '' } }],
    ['the provider says two', pairing, { signedClaims: { employee: ['external-1', 'x'] } }],
  ])('asks for no SCIM link where %s', async (_name, paired, changes) => {
    const { resolve, steps } = openMemory({ pairing: paired });
    expect(await resolve({ ...newcomer, ...changes })).toEqual({ outcome: 'create' });
    expect(steps[0]).toBe('lock email:new@people.example');
  });

  test('reads the one value of an attribute that a SAML response gives as a list', async () => {
    const { resolve } = openMemory({ pairing, provisioned: { 'external-1': 'bob' } });
    const signIn = { ...newcomer, signedClaims: { employee: ['external-1'] } };
    expect(await resolve(signIn)).toEqual({ outcome: 'link', person: 'bob' });
  });

  test('refuses by name a sign-in whose SCIM link changes at that moment, and writes nothing', async () => {
    const { resolve, steps } = openMemory({
      pairing,
      provisioned: { 'external-1': 'changed' },
      intents: [adaIntent],
    });
    expect(await resolve(newcomer)).toEqual(refused('sso-provisioning-changed'));
    expect(await resolve(linking)).toEqual(refused('sso-provisioning-changed'));
    expect(steps).toEqual(['acquire scim-1 external-1', 'acquire scim-1 external-1']);
  });

  test('links by an intent an identity provisioned to its person, and refuses one of another', async () => {
    const world = { pairing, intents: [adaIntent] };
    const own = openMemory({ ...world, provisioned: { 'external-1': 'ada' } });
    expect(await own.resolve(linking)).toEqual({ outcome: 'link', person: 'ada' });
    expect(own.steps).not.toContain('lock email:new@people.example');
    const bobs = openMemory({ ...world, provisioned: { 'external-1': 'bob' } });
    expect(await bobs.resolve(linking)).toEqual(refused('sso-identity-linked-elsewhere'));
    expect(bobs.open.size).toBe(1);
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
  test('takes over an account nobody proved the address of, once it is cleaned and verified, and joins it', async () => {
    const { resolve, steps } = openMemory({ adaProof: 'never-verified', members: [] });
    const signIn = { ...newcomer, email: ada.email };
    expect(await resolve(signIn)).toEqual({ outcome: 'link', person: 'ada', signInNumber: 7 });
    expect(steps).toEqual([
      'lock email:ada@people.example',
      'read ada@people.example',
      'lock organization:first',
      'lock person:ada',
      'lock session:session-1',
      'raise the counter',
      'write the person',
      'remove passkeys',
      'remove accounts',
      'remove sessions',
      'remove link intents',
      'join ada to first',
    ]);
  });

  test('refuses as an account like any other one whose address was proven meanwhile', async () => {
    const { resolve, steps } = openMemory({ adaProof: 'proven-meanwhile', members: [] });
    expect(await resolve({ ...newcomer, email: ada.email })).toEqual(
      refused('sso-account-not-linked'),
    );
    expect(steps.filter((step) => step.startsWith('remove') || step.startsWith('join'))).toEqual(
      [],
    );
  });

  describe('a link by an intent without a session', () => {
    const sessionlessIntent = { ...adaIntent, session: undefined };
    const world = { intents: [sessionlessIntent], sessions: [] };
    const signIn = { ...linking, browserSession: undefined };

    test('of one who is no member at an enforcing domain joins them, under the address, the organization and the person', async () => {
      const { resolve, steps } = openMemory({ ...world, members: [], rollout: 'enforced' });
      expect(await resolve(signIn)).toEqual({ outcome: 'link', person: 'ada' });
      expect(steps).toEqual([
        'lock email:new@people.example',
        'read new@people.example',
        'lock organization:first',
        'lock person:ada',
        'spend intent-1',
        'join ada to first',
      ]);
    });

    test('of one who is no member where the organization does not enforce SSO ends', async () => {
      for (const rollout of ['off', 'available'] as const) {
        const { resolve, open } = openMemory({ ...world, members: [], rollout });
        expect(await resolve(signIn)).toEqual(refused('sso-link-intent-ended'));
        expect(open.size).toBe(1);
      }
    });

    test('joins nobody who has an identity of the connection already, nor a member, nor holds the organization', async () => {
      const cases: readonly World[] = [
        { ...world, members: [], rollout: 'enforced', identities: ['connection-1'] },
        { ...world, rollout: 'enforced' },
      ];
      for (const each of cases) {
        const { resolve, steps } = openMemory(each);
        expect(await resolve(signIn)).toEqual({ outcome: 'link', person: 'ada' });
        expect(steps).not.toContain('lock organization:first');
        expect(steps).not.toContain('join ada to first');
      }
    });
  });

  test('joins nobody by a link from a session', async () => {
    const { resolve, steps } = openMemory({ intents: [adaIntent] });
    expect(await resolve(linking)).toEqual({ outcome: 'link', person: 'ada' });
    expect(steps).not.toContain('join ada to first');
  });
});
