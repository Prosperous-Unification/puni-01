import { describe, expect, test } from 'bun:test';
import { rejects } from 'node:assert/strict';
import type { PuniGrant } from '@puni-monorepo/user-platform-domain';
import type {
  PuniActivity,
  PuniInvitation,
  PuniMembership,
  PuniPerson,
} from '@puni-monorepo/user-platform-ports';
import type { PuniMembershipPorts } from './index';

const now = new Date('2026-12-15T10:00:00Z');
const later = new Date('2026-12-16T10:00:00Z');
const organization = 'org-1';

function grantOf(id: string, more: Partial<PuniGrant> = {}): PuniGrant {
  return {
    id: `grant_${id}`,
    kind: 'delegation',
    organization,
    person: 'bob',
    scopes: [],
    targets: [],
    audience: 'https://mcp.example',
    depth: 0,
    asThemself: false,
    version: 1,
    expiresAt: later,
    idleUntil: later,
    state: 'active',
    ...more,
  };
}

/** Each port over arrays, with every lock taken in order. */
function openPorts({
  members = [],
  grants = [],
  connections = [],
  invitations = [],
  people = [],
  keptOwners = [],
}: {
  readonly members?: PuniMembership[];
  readonly grants?: PuniGrant[];
  readonly connections?: string[];
  readonly invitations?: PuniInvitation[];
  readonly people?: PuniPerson[];
  /** The owners whom enforced SSO keeps, as the last with a passkey. */
  readonly keptOwners?: readonly string[];
} = {}) {
  const locks: string[] = [];
  const activity: PuniActivity[] = [];
  const sessions = new Map([
    ['session-ada', { id: 'session-ada', person: 'ada', expiresAt: later }],
    ['session-bob', { id: 'session-bob', person: 'bob', expiresAt: later }],
  ]);
  let organizations = [organization];
  const ownGrants = ['ada', 'bob'].map((person) =>
    grantOf(`self-${person}`, { kind: 'self', person, session: `session-${person}` }),
  );
  const stored = [...ownGrants, ...grants];
  const clock = { now };
  const settings = { idleTimeoutSeconds: 86_400 };
  const lastUses = new Map(stored.map(({ id }) => [id, now]));
  const indexOf = (id: string) => stored.findIndex((grant) => grant.id === id);
  const isSame = (one: PuniMembership) => (other: PuniMembership) =>
    one.organization === other.organization && one.person === other.person;
  const ports: PuniMembershipPorts = {
    transactionRunner: { run: (work) => work(undefined) },
    locks: {
      lock: (key) => {
        locks.push(key);
        return Promise.resolve();
      },
    },
    clock: { now: () => clock.now },
    organizations: {
      byId: (id) =>
        Promise.resolve(organizations.includes(id) ? { id, name: id, slug: id } : undefined),
      remove: (id) => {
        organizations = organizations.filter((each) => each !== id);
        return Promise.resolve();
      },
      addActivity: (row) => {
        activity.push(row);
        return Promise.resolve();
      },
    },
    memberships: {
      add: (membership) => {
        members.push(membership);
        return Promise.resolve();
      },
      byKey: (key) => Promise.resolve(members.find(isSame({ ...key, role: 'member' }))),
      ofOrganization: (id) => Promise.resolve(members.filter((each) => each.organization === id)),
      replace: (membership) => {
        members.splice(members.findIndex(isSame(membership)), 1, membership);
        return Promise.resolve();
      },
      remove: (key) => {
        members.splice(members.findIndex(isSame({ ...key, role: 'member' })), 1);
        return Promise.resolve();
      },
    },
    people: { byId: (id) => Promise.resolve(people.find((person) => person.id === id)) },
    invitations: {
      byId: (id) => Promise.resolve(invitations.find((each) => each.id === id)),
      accept: (id) => {
        const index = invitations.findIndex((each) => each.id === id);
        const found = invitations[index];
        if (found?.state !== 'pending') return Promise.resolve('not-pending');
        invitations.splice(index, 1, { ...found, state: 'accepted' });
        return Promise.resolve('accepted');
      },
    },
    sessions: {
      signedInSessionOf: (id) => {
        const session = sessions.get(id);
        return Promise.resolve(session && { ...session, signedInAt: now });
      },
    },
    // As identity's effectiveSelfGrantExpiry, with no lifetime short of the session's expiry.
    selfGrantBounds: ({ session, lastUse, now: at }) => {
      const idleMs = settings.idleTimeoutSeconds * 1000;
      const usedIdleUntil = new Date(at.getTime() + idleMs);
      const idleEnds = lastUse ? [lastUse.at.getTime() + idleMs, lastUse.idleUntil.getTime()] : [];
      return Promise.resolve({
        expiresAt: session.expiresAt,
        idleUntil: new Date(Math.min(usedIdleUntil.getTime(), ...idleEnds)),
        usedIdleUntil,
        unusedSince: new Date(at.getTime() - idleMs),
      });
    },
    grants: {
      useOf: (id) => {
        const lastUsedAt = lastUses.get(id);
        return Promise.resolve(lastUsedAt && { madeAt: now, lastUsedAt });
      },
      recordUse: ({ id, at, idleUntil, expiresAt }) => {
        const grant = stored[indexOf(id)];
        if (grant?.state !== 'active' || grant.expiresAt <= at || grant.idleUntil <= at) {
          return Promise.resolve('idle');
        }
        lastUses.set(id, at);
        const used = { ...grant, idleUntil: idleUntil ?? grant.idleUntil };
        stored.splice(indexOf(id), 1, { ...used, expiresAt: expiresAt ?? grant.expiresAt });
        return Promise.resolve('recorded');
      },
      endSelfGrant: ({ id, at }) => {
        const grant = stored[indexOf(id)];
        if (grant?.state === 'active') {
          const ended = { state: 'revoked', expiresAt: at, idleUntil: at } as const;
          stored.splice(indexOf(id), 1, { ...grant, ...ended, version: grant.version + 1 });
        }
        return Promise.resolve();
      },
      lapse: ({ id, at, unusedSince }) => {
        const grant = stored[indexOf(id)];
        const lastUse = lastUses.get(id) ?? now;
        const isIdle = grant && (grant.idleUntil <= at || lastUse <= unusedSince);
        if (grant?.state !== 'active' || !isIdle) return Promise.resolve('live');
        stored.splice(indexOf(id), 1, { ...grant, state: 'revoked', version: grant.version + 1 });
        return Promise.resolve('lapsed');
      },
      activeOfPerson: (person) =>
        Promise.resolve(stored.filter((each) => each.person === person && each.state === 'active')),
      activeOfOrganization: (id) =>
        Promise.resolve(
          stored.filter((each) => each.organization === id && each.state === 'active'),
        ),
      activeChildrenOf: (parents) =>
        Promise.resolve(
          stored.filter(
            ({ parent, state }) =>
              parent !== undefined && parents.includes(parent) && state === 'active',
          ),
        ),
      activeSelfGrantOf: ({ session, organization: id }) =>
        Promise.resolve(
          stored.find(
            (each) =>
              each.kind === 'self' &&
              each.session === session &&
              each.organization === id &&
              each.state === 'active',
          ),
        ),
      replace: (grant) => {
        const index = stored.findIndex(({ id }) => id === grant.id);
        if (stored[index]?.version !== grant.version - 1) return Promise.resolve('stale');
        stored.splice(index, 1, grant);
        return Promise.resolve('replaced');
      },
    },
    ssoConnections: {
      idsOfOrganization: () => Promise.resolve([...connections].sort()),
      lock: (id) => {
        locks.push(`connection:${id}`);
        return Promise.resolve();
      },
      remove: (id) => {
        connections.splice(connections.indexOf(id), 1);
        return Promise.resolve();
      },
    },
    ownerPasskeyLossRefusal: ({ person }) =>
      Promise.resolve(
        keptOwners.includes(person)
          ? { error: 'last-owner-passkey', error_description: 'kept' }
          : undefined,
      ),
  };
  return {
    ports,
    locks,
    activity,
    clock,
    settings,
    lastUses,
    members,
    connections,
    invitations,
    readOrganizations: () => organizations,
    readGrant: (id: string) => stored.find((grant) => grant.id === `grant_${id}`),
  };
}

const ada = { person: 'ada', session: 'session-ada' } as const;
const owners: PuniMembership[] = [
  { organization, person: 'ada', role: 'owner' },
  { organization, person: 'bob', role: 'owner' },
];

async function loadPath() {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { changeMembership, joinOrganization } = await import('./index');
  return { changeMembership, joinOrganization };
}

describe('[p10] the membership path', () => {
  test('a member removed loses their self grants and delegations in that organization, and the change is logged', async () => {
    const { changeMembership } = await loadPath();
    const grants = [
      grantOf('root'),
      grantOf('child', { parent: 'grant_root', depth: 1 }),
      grantOf('elsewhere', { organization: 'org-2' }),
    ];
    const members: PuniMembership[] = [
      { organization, person: 'ada', role: 'owner' },
      { organization, person: 'bob', role: 'member' },
    ];
    const opened = openPorts({ members, grants });
    const answer = await changeMembership(opened.ports, {
      kind: 'remove',
      organization,
      person: 'bob',
      by: ada,
    });
    expect(answer).toEqual({ membership: undefined });
    expect(opened.members.map(({ person }) => person)).toEqual(['ada']);
    for (const id of ['self-bob', 'root', 'child']) {
      expect([id, opened.readGrant(id)?.state]).toEqual([id, 'revoked']);
    }
    expect(opened.readGrant('elsewhere')?.state).toBe('active');
    expect(opened.readGrant('self-ada')?.state).toBe('active');
    expect(opened.activity).toEqual([
      {
        organization,
        actor: { kind: 'person', id: 'ada' },
        session: 'session-ada',
        action: 'member.remove',
        target: 'member:bob',
        summary: 'removed a member with the role member',
        at: now,
      },
    ]);
  });

  test("judges the asker's self grant by the organization's idle timeout as it is now, and records the change as its use", async () => {
    const { changeMembership } = await loadPath();
    const opened = openPorts({ members: [...owners] });
    const minutesOn = (minutes: number) => new Date(now.getTime() + minutes * 60_000);
    const promote = { kind: 'change-role', organization, person: 'bob', by: ada } as const;
    opened.clock.now = minutesOn(60);
    expect(await changeMembership(opened.ports, { ...promote, role: 'admin' })).toMatchObject({
      membership: { role: 'admin' },
    });
    expect(opened.lastUses.get('grant_self-ada')).toEqual(minutesOn(60));
    // Shortened to half an hour: the next change, 45 minutes after that use, finds it lapsed.
    opened.settings.idleTimeoutSeconds = 1800;
    opened.clock.now = minutesOn(105);
    expect(await changeMembership(opened.ports, { ...promote, role: 'owner' })).toMatchObject({
      refusal: { error: 'self-grant-required' },
    });
    expect(opened.readGrant('self-ada')?.state).toBe('revoked');
    expect(opened.members.find(({ person }) => person === 'bob')?.role).toBe('admin');
  });

  test('refuses a change by a self grant past its stored idle deadline, though a longer idle timeout came after it', async () => {
    const { changeMembership } = await loadPath();
    const opened = openPorts({ members: [...owners] });
    const minutesOn = (minutes: number) => new Date(now.getTime() + minutes * 60_000);
    const change = { kind: 'change-role', organization, person: 'bob', by: ada } as const;
    opened.settings.idleTimeoutSeconds = 1800;
    opened.clock.now = minutesOn(10);
    expect(await changeMembership(opened.ports, { ...change, role: 'admin' })).toMatchObject({
      membership: { role: 'admin' },
    });
    opened.settings.idleTimeoutSeconds = 86_400;
    opened.clock.now = minutesOn(50);
    expect(await changeMembership(opened.ports, { ...change, role: 'owner' })).toMatchObject({
      refusal: { error: 'self-grant-required' },
    });
    expect(opened.readGrant('self-ada')?.state).toBe('revoked');
  });

  test('takes the organization, then the session, before it reads; a deletion takes each connection before both', async () => {
    const { changeMembership, joinOrganization } = await loadPath();
    const changes = [
      { kind: 'leave' },
      { kind: 'remove', person: 'bob' },
      { kind: 'change-role', person: 'bob', role: 'admin' },
    ] as const;
    for (const change of changes) {
      const opened = openPorts({ members: [...owners] });
      await changeMembership(opened.ports, { ...change, organization, by: ada });
      expect([change.kind, opened.locks]).toEqual([
        change.kind,
        [`organization:${organization}`, 'session:session-ada'],
      ]);
    }
    const deleting = openPorts({ members: [...owners], connections: ['sso-b', 'sso-a'] });
    await changeMembership(deleting.ports, { kind: 'delete-organization', organization, by: ada });
    expect(deleting.locks).toEqual([
      'connection:sso-a',
      'connection:sso-b',
      `organization:${organization}`,
      'session:session-ada',
    ]);
    const joining = openPorts();
    const join = { organization, person: 'eve', role: 'member', by: { kind: 'system' } } as const;
    await joinOrganization(joining.ports, { kind: 'join', ...join });
    expect(joining.locks).toEqual([`organization:${organization}`]);
  });

  test('the last owner is neither removed, demoted nor let leave', async () => {
    const { changeMembership } = await loadPath();
    const changes = [
      { kind: 'leave' },
      { kind: 'remove', person: 'ada' },
      { kind: 'change-role', person: 'ada', role: 'admin' },
    ] as const;
    for (const change of changes) {
      const opened = openPorts({ members: [{ organization, person: 'ada', role: 'owner' }] });
      const answer = await changeMembership(opened.ports, { ...change, organization, by: ada });
      expect([change.kind, answer]).toMatchObject([
        change.kind,
        { refusal: { error: 'last-owner' } },
      ]);
      expect(opened.activity).toEqual([]);
    }
  });

  test('an owner whom enforced SSO keeps, as the last with a passkey, is neither removed, demoted nor let leave; a member who is no owner is not asked of', async () => {
    const { changeMembership } = await loadPath();
    const changes = [
      { kind: 'leave', by: { person: 'bob', session: 'session-bob' } },
      { kind: 'remove', person: 'bob', by: ada },
      { kind: 'change-role', person: 'bob', role: 'admin', by: ada },
    ] as const;
    for (const keptOwners of [['bob'], []]) {
      for (const change of changes) {
        const opened = openPorts({ members: [...owners], keptOwners });
        const answer = await changeMembership(opened.ports, { ...change, organization });
        const shown = 'refusal' in answer ? answer.refusal.error : undefined;
        const expected = keptOwners.length > 0 ? 'last-owner-passkey' : undefined;
        expect([change.kind, shown]).toEqual([change.kind, expected]);
        expect(opened.activity).toHaveLength(expected === undefined ? 1 : 0);
      }
    }
    const cy: PuniMembership = { organization, person: 'cy', role: 'member' };
    const opened = openPorts({ members: [...owners, cy], keptOwners: ['cy'] });
    const removed = await changeMembership(opened.ports, {
      kind: 'remove',
      person: 'cy',
      by: ada,
      organization,
    });
    expect('refusal' in removed).toBe(false);
  });

  test('a member without a live self grant there changes nothing', async () => {
    const { changeMembership } = await loadPath();
    const opened = openPorts({ members: [...owners] });
    const elsewhere = { person: 'ada', session: 'session-bob' };
    const answer = await changeMembership(opened.ports, {
      kind: 'remove',
      organization,
      person: 'bob',
      by: elsewhere,
    });
    expect(answer).toMatchObject({ refusal: { error: 'self-grant-required' } });
    expect(opened.members).toHaveLength(2);
  });

  test('a deletion revokes every grant of the organization, removes its connections and the organization, and is logged', async () => {
    const { changeMembership } = await loadPath();
    const opened = openPorts({
      members: [...owners],
      grants: [grantOf('agent', { person: 'carol' }), grantOf('other', { organization: 'org-2' })],
      connections: ['sso-a'],
    });
    const deleting = { kind: 'delete-organization', organization, by: ada } as const;
    expect(await changeMembership(opened.ports, deleting)).toEqual({ membership: undefined });
    for (const id of ['self-ada', 'self-bob', 'agent']) {
      expect([id, opened.readGrant(id)?.state]).toEqual([id, 'revoked']);
    }
    expect(opened.readGrant('other')?.state).toBe('active');
    expect(opened.connections).toEqual([]);
    expect(opened.readOrganizations()).toEqual([]);
    expect(opened.activity.map(({ action, target }) => [action, target])).toEqual([
      ['organization.delete', `organization:${organization}`],
    ]);
  });

  test('a deletion that finds a connection it did not lock locks again', async () => {
    const { changeMembership } = await loadPath();
    const opened = openPorts({ members: [...owners], connections: ['sso-a'] });
    const { ssoConnections } = opened.ports;
    const lock = ssoConnections.lock.bind(ssoConnections);
    let added = false;
    opened.ports = {
      ...opened.ports,
      ssoConnections: {
        ...ssoConnections,
        lock: async (id) => {
          await lock(id);
          if (added) return;
          added = true;
          opened.connections.push('sso-b');
        },
      },
    };
    await changeMembership(opened.ports, { kind: 'delete-organization', organization, by: ada });
    expect(opened.locks.filter((key) => key.startsWith('connection:'))).toEqual([
      'connection:sso-a',
      'connection:sso-a',
      'connection:sso-b',
    ]);
    expect(opened.connections).toEqual([]);
  });

  test('a grant changed under the lock rolls the change back by name', async () => {
    const { changeMembership } = await loadPath();
    const members: PuniMembership[] = [...owners, { organization, person: 'eve', role: 'member' }];
    const opened = openPorts({ members, grants: [grantOf('eve', { person: 'eve' })] });
    opened.ports = {
      ...opened.ports,
      grants: { ...opened.ports.grants, replace: () => Promise.resolve('stale') },
    };
    const removing = { kind: 'remove', organization, person: 'eve', by: ada } as const;
    await rejects(changeMembership(opened.ports, removing), /grant_eve was changed/u);
  });

  test('an invitation is accepted once, by a verified person at its address', async () => {
    const { changeMembership } = await loadPath();
    const invitation: PuniInvitation = {
      id: 'invitation-1',
      organization,
      email: 'Eve@People.example',
      role: 'admin',
      state: 'pending',
      expiresAt: later,
    };
    const eve = { id: 'eve', name: 'Eve', email: 'eve@people.example', emailVerified: true };
    const opened = openPorts({ invitations: [invitation], people: [eve] });
    const accepting = {
      kind: 'accept-invitation',
      organization,
      invitation: invitation.id,
      by: { person: 'eve', session: 'session-eve' },
    } as const;
    expect(await changeMembership(opened.ports, accepting)).toEqual({
      membership: { organization, person: 'eve', role: 'admin' },
    });
    expect(opened.locks).toEqual([`organization:${organization}`]);
    expect(opened.activity.map(({ action, session }) => [action, session])).toEqual([
      ['invitation.accept', 'session-eve'],
    ]);
    expect(await changeMembership(opened.ports, accepting)).toMatchObject({
      refusal: { error: 'invitation-not-found' },
    });

    const unverified = openPorts({
      invitations: [invitation],
      people: [{ ...eve, emailVerified: false }],
    });
    expect(await changeMembership(unverified.ports, accepting)).toMatchObject({
      refusal: { error: 'email-not-verified' },
    });
    const someoneElse = openPorts({
      invitations: [invitation],
      people: [{ ...eve, email: 'mallory@people.example' }],
    });
    expect(await changeMembership(someoneElse.ports, accepting)).toMatchObject({
      refusal: { error: 'not-the-invitee' },
    });
    const elsewhere = { ...accepting, organization: 'org-2' };
    expect(
      await changeMembership(openPorts({ invitations: [invitation] }).ports, elsewhere),
    ).toMatchObject({ refusal: { error: 'invitation-not-found' } });
  });

  test('a join adds a member once, and a member of no organization there is none', async () => {
    const { joinOrganization } = await loadPath();
    const opened = openPorts();
    const join = {
      kind: 'join',
      organization,
      person: 'eve',
      role: 'member',
      by: { kind: 'scim-connection', id: 'scim-1' },
    } as const;
    expect(await joinOrganization(opened.ports, join)).toEqual({
      membership: { organization, person: 'eve', role: 'member' },
    });
    expect(await joinOrganization(opened.ports, join)).toMatchObject({
      refusal: { error: 'already-a-member' },
    });
    expect(opened.activity).toEqual([
      {
        organization,
        actor: { kind: 'scim-connection', id: 'scim-1' },
        action: 'member.join',
        target: 'member:eve',
        summary: 'joined as member',
        at: now,
      },
    ]);
    const nowhere = await joinOrganization(opened.ports, { ...join, organization: 'org-9' });
    expect(nowhere).toMatchObject({ refusal: { error: 'organization-not-found' } });
  });

  test("a creation is logged in the plugin's transaction, and the plugin's refusal rolls it back", async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { createOrganization } = await import('./index');
    const adaPerson = { id: 'ada', name: 'Ada', email: 'ada@people.example', emailVerified: true };
    const { ports, activity } = openPorts({ people: [adaPerson] });
    const outcomes: string[] = [];
    const transactionRunner = {
      run: async <T>(work: (transaction: unknown) => Promise<T>) => {
        try {
          const value = await work(undefined);
          outcomes.push('committed');
          return value;
        } catch (cause) {
          outcomes.push('rolled back');
          activity.splice(0);
          throw cause;
        }
      },
    };
    const queued: unknown[] = [];
    const feedEvents = {
      queue: (event: unknown) => {
        queued.push(event);
        return Promise.resolve();
      },
    };
    const logging = { ...ports, transactionRunner, feedEvents };
    const created = await createOrganization(logging, ada, () =>
      Promise.resolve({ organization: 'org-2' }),
    );
    expect(created).toEqual({ organization: 'org-2' });
    // The plugin writes the owner's membership itself, past the repository that tells the others.
    expect(queued).toEqual([
      {
        topic: 'org:org-2/members',
        kind: 'membership-changed',
        payload: { person: 'ada', role: 'owner' },
      },
    ]);
    expect(activity).toMatchObject([
      {
        organization: 'org-2',
        actor: { kind: 'person', id: 'ada' },
        session: 'session-ada',
        action: 'organization.create',
        target: 'organization:org-2',
      },
    ]);
    const refusal = { error: 'organization-already-exists' };
    expect(await createOrganization(logging, ada, () => Promise.resolve({ refusal }))).toEqual({
      refusal,
    });
    expect(outcomes).toEqual(['committed', 'rolled back']);
    expect(activity).toEqual([]);
  });

  test('an account whose email address is not verified makes no organization', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { createOrganization } = await import('./index');
    const unverified = {
      id: 'ada',
      name: 'Ada',
      email: 'ada@people.example',
      emailVerified: false,
    };
    const { ports, activity } = openPorts({ people: [unverified] });
    let created = 0;
    const feedEvents = { queue: () => Promise.reject(new Error('nothing is told')) };
    const answer = await createOrganization({ ...ports, feedEvents }, ada, () => {
      created += 1;
      return Promise.resolve({ organization: 'org-2' });
    });
    expect(answer).toMatchObject({ refusal: { error: 'email-not-verified' } });
    expect(created).toBe(0);
    expect(activity).toEqual([]);
  });

  test('a demotion revokes the self grants and delegations of the member there; a promotion revokes none', async () => {
    const { changeMembership } = await loadPath();
    const grants = [
      grantOf('root'),
      grantOf('child', { parent: 'grant_root', depth: 1 }),
      grantOf('elsewhere', { organization: 'org-2' }),
    ];
    const members: PuniMembership[] = [
      { organization, person: 'ada', role: 'owner' },
      { organization, person: 'bob', role: 'member' },
    ];
    const opened = openPorts({ members, grants });
    const changeTo = (role: 'admin' | 'member') =>
      changeMembership(opened.ports, {
        kind: 'change-role',
        organization,
        person: 'bob',
        role,
        by: ada,
      });
    expect(await changeTo('admin')).toEqual({
      membership: { organization, person: 'bob', role: 'admin' },
    });
    expect(opened.readGrant('self-bob')?.state).toBe('active');
    expect(opened.readGrant('root')?.state).toBe('active');

    expect(await changeTo('member')).toEqual({
      membership: { organization, person: 'bob', role: 'member' },
    });
    for (const id of ['self-bob', 'root', 'child']) {
      expect([id, opened.readGrant(id)?.state]).toEqual([id, 'revoked']);
    }
    expect(opened.readGrant('elsewhere')?.state).toBe('active');
    expect(opened.readGrant('self-ada')?.state).toBe('active');
    expect(opened.activity.map(({ summary }) => summary)).toEqual([
      'changed a role from member to admin',
      'changed a role from admin to member',
    ]);
  });

  test('a deletion removes only the connections it locked, not one registered after it read them', async () => {
    const { changeMembership } = await loadPath();
    const opened = openPorts({ members: [...owners], connections: ['sso-a'] });
    const { grants, ssoConnections } = opened.ports;
    const removed: string[] = [];
    opened.ports = {
      ...opened.ports,
      grants: {
        ...grants,
        activeOfOrganization: (id) => {
          opened.connections.push('sso-late');
          return grants.activeOfOrganization(id);
        },
      },
      ssoConnections: {
        ...ssoConnections,
        remove: (id) => {
          removed.push(id);
          return ssoConnections.remove(id);
        },
      },
    };
    await changeMembership(opened.ports, { kind: 'delete-organization', organization, by: ada });
    expect(removed).toEqual(['sso-a']);
    expect(opened.connections).toEqual(['sso-late']);
  });
});

describe('[p10] the membership path of a directory', () => {
  const by = { kind: 'scim-connection', id: 'directory-1' } as const;

  async function loadDirectoryChange() {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { applyDirectoryChange } = await import('./index');
    return applyDirectoryChange;
  }

  test('joins, changes and removes a person under the organization, logging each change once', async () => {
    const applyDirectoryChange = await loadDirectoryChange();
    const opened = openPorts({ grants: [grantOf('root')] });
    const change = (role: 'admin' | 'member' | undefined) =>
      applyDirectoryChange(opened.ports, { organization, person: 'bob', role, by });

    expect(await change('member')).toEqual({ organization, person: 'bob', role: 'member' });
    expect(await change('member')).toEqual({ organization, person: 'bob', role: 'member' });
    expect(await change('admin')).toEqual({ organization, person: 'bob', role: 'admin' });
    expect(opened.readGrant('root')?.state).toBe('active');
    expect(await change('member')).toMatchObject({ role: 'member' });
    // A demotion revokes what the member held there.
    expect(opened.readGrant('root')?.state).toBe('revoked');
    expect(await change(undefined)).toBeUndefined();
    expect(await change(undefined)).toBeUndefined();
    expect(opened.members).toEqual([]);
    expect(opened.locks).toEqual(Array.from({ length: 6 }, () => `organization:${organization}`));
    expect(opened.activity.map(({ action, actor, target }) => [action, actor, target])).toEqual(
      ['member.join', 'member.role-change', 'member.role-change', 'member.remove'].map((action) => [
        action,
        by,
        'member:bob',
      ]),
    );
  });

  test('leaves an owner as they are, whatever the directory gives', async () => {
    const applyDirectoryChange = await loadDirectoryChange();
    const opened = openPorts({ members: [...owners] });
    for (const role of ['admin', 'member', undefined] as const) {
      await applyDirectoryChange(opened.ports, { organization, person: 'bob', role, by });
    }
    expect(opened.members).toEqual(owners);
    expect(opened.activity).toEqual([]);
  });
});
