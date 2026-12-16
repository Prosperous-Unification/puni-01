import { describe, expect, test } from 'bun:test';
import type { PuniGrant } from '@puni-monorepo/user-platform-domain';
import type {
  PuniActivity,
  PuniMembership,
  PuniRecovery,
  PuniRollout,
  PuniRolloutState,
  PuniSession,
} from '@puni-monorepo/user-platform-ports';

const now = new Date('2026-12-16T10:00:00Z');
const later = new Date('2026-12-17T10:00:00Z');
const organization = 'org-1';

function grantOf(id: string, more: Partial<PuniGrant> = {}): PuniGrant {
  return {
    id: `grant_${id}`,
    kind: 'self',
    organization,
    person: 'ada',
    scopes: [],
    targets: [],
    audience: 'https://gateway.example',
    depth: 0,
    asThemself: false,
    version: 1,
    expiresAt: later,
    idleUntil: later,
    state: 'active',
    ...more,
  };
}

interface World {
  readonly state?: PuniRolloutState;
  readonly members?: readonly PuniMembership[];
  readonly passkeys?: Readonly<Record<string, readonly string[]>>;
  /** Connection ids of the organization, each with whether its domain is verified. */
  readonly connections?: Readonly<Record<string, boolean>>;
  readonly sessions?: readonly PuniSession[];
  readonly grants?: readonly PuniGrant[];
  readonly recoveries?: readonly PuniRecovery[];
  /** The organization that holds the domain of each person's address, verified. */
  readonly domainHolder?: string;
}

const members: readonly PuniMembership[] = [
  { organization, person: 'ada', role: 'owner' },
  { organization, person: 'bob', role: 'admin' },
  { organization, person: 'cy', role: 'member' },
];

/** Each port over memory, and every step taken in order. */
function openWorld({
  state = 'available',
  passkeys = { ada: ['passkey-ada'] },
  connections = { 'sso-1': true },
  sessions = [
    { id: 'session-sso', person: 'bob', expiresAt: later, ssoConnection: 'sso-1' },
    { id: 'session-password', person: 'bob', expiresAt: later },
    { id: 'session-ada', person: 'ada', expiresAt: later },
  ],
  grants = [],
  recoveries = [],
  domainHolder,
  ...world
}: World = {}) {
  const steps: string[] = [];
  const activity: PuniActivity[] = [];
  const memberships = [...(world.members ?? members)];
  const storedPasskeys = new Map(
    Object.entries(passkeys).map(([person, ids]) => [person, [...ids]]),
  );
  let rollout: PuniRollout | undefined = { organization, state };
  const revoked: string[] = [];
  const ports = {
    transactionRunner: {
      run: async <T>(work: (transaction: unknown) => Promise<T>) => {
        steps.push('begin');
        const answer = await work(undefined);
        steps.push('commit');
        return answer;
      },
    },
    locks: {
      lock: (key: string) => {
        steps.push(`lock ${key}`);
        return Promise.resolve();
      },
    },
    clock: { now: () => now },
    memberships: {
      byKey: ({ person }: { readonly person: string }) =>
        Promise.resolve(memberships.find((each) => each.person === person)),
      ofOrganization: () => Promise.resolve(memberships),
      ofPerson: (person: string) =>
        Promise.resolve(memberships.filter((each) => each.person === person)),
    },
    people: {
      byId: (id: string) =>
        Promise.resolve({ id, name: id, email: `${id}@people.example`, emailVerified: true }),
    },
    domainClaims: {
      verifiedClaimOf: (domain: string) =>
        Promise.resolve(
          domainHolder === undefined
            ? undefined
            : { organization: domainHolder, domain, challenge: 'c', state: 'verified' as const },
        ),
    },
    sessions: { byId: (id: string) => Promise.resolve(sessions.find((each) => each.id === id)) },
    ssoConnections: {
      byId: (id: string) =>
        Promise.resolve(id in connections ? { id, organization } : { id, organization: 'other' }),
      idsOfOrganization: () => Promise.resolve(Object.keys(connections)),
      settingsOf: (id: string) =>
        Promise.resolve({
          id,
          organization,
          domain: 'people.example',
          domainVerified: connections[id] ?? false,
          protocol: 'saml' as const,
          identity: { entityId: id, signInUrl: 'https://idp.example/sso' },
        }),
    },
    waysIn: {
      ofPerson: (person: string) => {
        steps.push(`read passkeys of ${person}`);
        const ids = storedPasskeys.get(person) ?? [];
        return Promise.resolve({ accounts: [], passkeys: ids, sessions: [], linkIntents: [] });
      },
      remove: (kind: string, ids: readonly string[]) => {
        steps.push(`remove ${kind} ${ids.join(',')}`);
        for (const [person, held] of storedPasskeys) {
          storedPasskeys.set(
            person,
            held.filter((id) => !ids.includes(id)),
          );
        }
        return Promise.resolve();
      },
    },
    rollouts: {
      stateOf: () => {
        steps.push('read state');
        return Promise.resolve(rollout?.state ?? 'off');
      },
    },
    rolloutSettings: {
      byOrganization: () => {
        steps.push('read rollout');
        return Promise.resolve(rollout);
      },
      save: (saved: PuniRollout) => {
        steps.push(`save ${saved.state}`);
        rollout = saved;
        return Promise.resolve();
      },
    },
    recoveries: {
      openOf: ({ session, at }: { readonly session: string; readonly at: Date }) =>
        Promise.resolve(recoveries.find((each) => each.session === session && each.endsAt > at)),
    },
    grants: {
      activeOfOrganization: () =>
        Promise.resolve(grants.filter((grant) => !revoked.includes(grant.id))),
    },
    revokeGrants: (roots: readonly PuniGrant[]) => {
      steps.push(`revoke ${roots.map(({ id }) => id).join(',')}`);
      revoked.push(...roots.map(({ id }) => id));
      return Promise.resolve();
    },
    organizations: {
      addActivity: (row: PuniActivity) => {
        steps.push(`log ${row.action}`);
        activity.push(row);
        return Promise.resolve();
      },
    },
  };
  return {
    ports,
    steps,
    activity,
    memberships,
    revoked,
    readRollout: () => rollout,
    readPasskeys: (person: string) => storedPasskeys.get(person),
  };
}

const bySso = { organization, person: 'bob', session: 'session-sso' } as const;

async function loadEnforcement() {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  return import('./index');
}

describe('[p10] turning enforcement on', () => {
  test('takes organization:<id> before it reads, enforces, revokes in that transaction what no SSO sign-in backs, and logs it', async () => {
    const { turnOnEnforcement } = await loadEnforcement();
    const grants = [
      grantOf('sso', { person: 'bob', session: 'session-sso', ssoConnection: 'sso-1' }),
      grantOf('password', { person: 'bob', session: 'session-password' }),
      grantOf('delegation-sso', { kind: 'delegation', session: 'session-sso' }),
      grantOf('delegation-password', { kind: 'delegation', session: 'session-password' }),
      grantOf('delegation-ended', { kind: 'delegation', session: 'session-gone' }),
    ];
    const world = openWorld({ grants });
    expect(await turnOnEnforcement(world.ports, bySso)).toEqual({
      rollout: { organization, state: 'enforced' },
    });
    expect(world.steps.slice(0, 3)).toEqual([
      'begin',
      `lock organization:${organization}`,
      'read rollout',
    ]);
    expect(world.steps.slice(-4)).toEqual([
      'save enforced',
      'revoke grant_password,grant_delegation-password,grant_delegation-ended',
      'log enforcement.on',
      'commit',
    ]);
    expect(world.activity).toMatchObject([
      { organization, actor: { kind: 'person', id: 'bob' }, session: 'session-sso' },
    ]);
    // Asked again, it answers the state and revokes nothing more.
    expect(await turnOnEnforcement(world.ports, bySso)).toMatchObject({
      rollout: { state: 'enforced' },
    });
    expect(world.activity).toHaveLength(1);
  });

  test('is refused by name, the first precondition missing, and changes nothing', async () => {
    const { turnOnEnforcement } = await loadEnforcement();
    const cases = [
      [{ state: 'off' }, bySso, 'rollout-not-available'],
      [{ connections: { 'sso-1': false } }, bySso, 'sso-connection-not-active'],
      [{}, { ...bySso, session: 'session-password' }, 'sso-sign-in-required'],
      [{}, { ...bySso, session: 'session-ada' }, 'sso-sign-in-required'],
      [{ passkeys: { bob: ['passkey-bob'] } }, bySso, 'owner-passkey-required'],
      [{}, { ...bySso, person: 'cy' }, 'not-permitted'],
    ] as const;
    for (const [world, actor, error] of cases) {
      const opened = openWorld(world);
      const answer = await turnOnEnforcement(opened.ports, actor);
      expect([error, answer]).toMatchObject([error, { refusal: { error } }]);
      expect(opened.steps.filter((step) => /^(save|revoke|log)/u.test(step))).toEqual([]);
    }
  });
});

describe('[p10] turning enforcement off and the SSO settings under it', () => {
  test('need a session through the organization’s connection, or one in an open recovery', async () => {
    const { enforcedSettingsRefusal, turnOffEnforcement } = await loadEnforcement();
    const recovery = {
      organization,
      owner: 'ada',
      session: 'session-ada',
      openedAt: now,
      endsAt: later,
    };
    const world = openWorld({ state: 'enforced', recoveries: [recovery] });
    const asked = (session: string | undefined) => ({ organization, session });
    expect(await enforcedSettingsRefusal(world.ports, asked('session-sso'))).toBeUndefined();
    expect(await enforcedSettingsRefusal(world.ports, asked('session-ada'))).toBeUndefined();
    for (const session of ['session-password', undefined]) {
      expect(await enforcedSettingsRefusal(world.ports, asked(session))).toMatchObject({
        error: 'sso-session-required',
      });
    }
    const byPassword = { organization, person: 'bob', session: 'session-password' };
    expect(await turnOffEnforcement(world.ports, byPassword)).toMatchObject({
      refusal: { error: 'sso-session-required' },
    });
    expect(world.readRollout()?.state).toBe('enforced');
    const inRecovery = { organization, person: 'ada', session: 'session-ada' };
    expect(await turnOffEnforcement(world.ports, inRecovery)).toEqual({
      rollout: { organization, state: 'available' },
    });
    expect(world.activity.map(({ action }) => action)).toEqual(['enforcement.off']);
    // Once SSO is no longer enforced, the settings are its admins' as ever.
    expect(await enforcedSettingsRefusal(world.ports, asked('session-password'))).toBeUndefined();
  });

  test('a recovery past its hour admits nothing', async () => {
    const { enforcedSettingsRefusal } = await loadEnforcement();
    const ended = {
      organization,
      owner: 'ada',
      session: 'session-ada',
      openedAt: now,
      endsAt: now,
    };
    const world = openWorld({ state: 'enforced', recoveries: [ended] });
    expect(
      await enforcedSettingsRefusal(world.ports, { organization, session: 'session-ada' }),
    ).toMatchObject({ error: 'sso-session-required' });
  });
});

describe('[p10] enforcement at selection and at a passkey’s enrolment', () => {
  test('an enforcing organization takes only sessions through its connections, and a person at its domain gets a self grant nowhere without SSO', async () => {
    const { enforcedSelectionRefusal } = await loadEnforcement();
    const enforcing = openWorld({ state: 'enforced' });
    const asked = (session: string, at = organization) => ({ session, organization: at });
    expect(await enforcedSelectionRefusal(enforcing.ports, asked('session-sso'))).toBeUndefined();
    expect(
      await enforcedSelectionRefusal(enforcing.ports, asked('session-password')),
    ).toMatchObject({ error: 'sso-session-required' });
    const available = openWorld({ state: 'available' });
    expect(
      await enforcedSelectionRefusal(available.ports, asked('session-password')),
    ).toBeUndefined();
    const atDomain = openWorld({ state: 'enforced', domainHolder: organization });
    expect(
      await enforcedSelectionRefusal(atDomain.ports, asked('session-password', 'org-2')),
    ).toMatchObject({ error: 'sso-session-required' });
  });

  test('a person of an enforcing organization adds a passkey only from a session through its connection', async () => {
    const { passkeyEnrolmentRefusal } = await loadEnforcement();
    const enforcing = openWorld({ state: 'enforced' });
    expect(
      await passkeyEnrolmentRefusal(enforcing.ports, { person: 'bob', session: 'session-sso' }),
    ).toBeUndefined();
    expect(
      await passkeyEnrolmentRefusal(enforcing.ports, {
        person: 'bob',
        session: 'session-password',
      }),
    ).toMatchObject({ error: 'sso-session-required' });
    const available = openWorld();
    expect(
      await passkeyEnrolmentRefusal(available.ports, {
        person: 'bob',
        session: 'session-password',
      }),
    ).toBeUndefined();
  });
});

test('[p10] a passkey signs in nobody an organization enforces SSO on, by their membership or by their address', async () => {
  const { firstFactorPasskeyRefusal } = await loadEnforcement();
  const enforcing = openWorld({ state: 'enforced' });
  // cy's address is at a domain nobody holds, and cy is a member.
  expect(await firstFactorPasskeyRefusal(enforcing.ports, 'cy')).toMatchObject({
    error: 'sso-required',
  });
  expect(await firstFactorPasskeyRefusal(enforcing.ports, 'dee')).toBeUndefined();
  const byAddress = openWorld({ state: 'enforced', members: [], domainHolder: organization });
  expect(await firstFactorPasskeyRefusal(byAddress.ports, 'dee')).toMatchObject({
    error: 'sso-required',
  });
  expect(await firstFactorPasskeyRefusal(openWorld().ports, 'cy')).toBeUndefined();
});

test('[p10] an enforcing organization keeps its owner while no other owner has a passkey', async () => {
  const { ownerPasskeyLossRefusal } = await loadEnforcement();
  const twoOwners: readonly PuniMembership[] = [
    { organization, person: 'ada', role: 'owner' },
    { organization, person: 'bob', role: 'owner' },
  ];
  const asked = { organization, person: 'ada' };
  const alone = openWorld({ state: 'enforced', members: twoOwners });
  expect(await ownerPasskeyLossRefusal(alone.ports, asked)).toMatchObject({
    error: 'last-owner-passkey',
  });
  const backed = openWorld({
    state: 'enforced',
    members: twoOwners,
    passkeys: { ada: ['passkey-ada'], bob: ['passkey-bob'] },
  });
  expect(await ownerPasskeyLossRefusal(backed.ports, asked)).toBeUndefined();
  const available = openWorld({ members: twoOwners });
  expect(await ownerPasskeyLossRefusal(available.ports, asked)).toBeUndefined();
});

describe('[p10] the deletion of a passkey', () => {
  const ownersOfTwo: readonly PuniMembership[] = [
    { organization, person: 'ada', role: 'owner' },
    { organization: 'org-0', person: 'ada', role: 'owner' },
    { organization: 'org-2', person: 'ada', role: 'member' },
  ];

  test("takes organization:<id> of each organization its person owns, by id, before it reads, and refuses an enforcing organization's last owner passkey", async () => {
    const { deletePasskey } = await loadEnforcement();
    const world = openWorld({ state: 'enforced', members: ownersOfTwo });
    const asked = { person: 'ada', session: 'session-ada', passkey: 'passkey-ada' };
    expect(await deletePasskey(world.ports, asked)).toMatchObject({
      refusal: { error: 'last-owner-passkey' },
    });
    expect(world.steps.slice(0, 3)).toEqual([
      'begin',
      'lock organization:org-0',
      'lock organization:org-1',
    ]);
    expect(world.readPasskeys('ada')).toEqual(['passkey-ada']);
  });

  test('deletes it while another passkey of an owner is left, or nothing is enforced', async () => {
    const { deletePasskey } = await loadEnforcement();
    const asked = { person: 'ada', session: 'session-ada', passkey: 'passkey-ada' };
    const twice = openWorld({
      state: 'enforced',
      passkeys: { ada: ['passkey-ada', 'passkey-ada-2'] },
    });
    expect(await deletePasskey(twice.ports, asked)).toEqual({ deleted: 'passkey-ada' });
    expect(twice.readPasskeys('ada')).toEqual(['passkey-ada-2']);
    const available = openWorld();
    expect(await deletePasskey(available.ports, asked)).toEqual({ deleted: 'passkey-ada' });
    expect(await deletePasskey(available.ports, asked)).toMatchObject({
      refusal: { error: 'passkey-not-found' },
    });
  });

  test('locks again where the person came to own an organization after it read them', async () => {
    const { deletePasskey } = await loadEnforcement();
    const world = openWorld({ members: [{ organization, person: 'ada', role: 'member' }] });
    const { ofPerson } = world.ports.memberships;
    let reads = 0;
    world.ports.memberships.ofPerson = async (person) => {
      reads += 1;
      // Promoted between the read before the transaction and the one under its locks.
      if (reads === 2) world.memberships.splice(0, 1, { organization, person, role: 'owner' });
      return ofPerson(person);
    };
    const asked = { person: 'ada', session: 'session-ada', passkey: 'passkey-ada' };
    expect(await deletePasskey(world.ports, asked)).toEqual({ deleted: 'passkey-ada' });
    expect(world.steps.filter((step) => step.startsWith('lock'))).toEqual([
      `lock organization:${organization}`,
    ]);
  });
});
