import { describe, expect, test } from 'bun:test';
import type { PuniGrant } from '@puni-monorepo/user-platform-domain';
import type {
  PuniActivity,
  PuniMembership,
  PuniScimConnection,
} from '@puni-monorepo/user-platform-ports';
import type { PuniScimManagementPorts } from './index';

const now = new Date('2026-12-15T10:00:00Z');
const later = new Date('2026-12-16T10:00:00Z');
const organization = 'org-1';
const actor = { organization, person: 'ada', session: 'session-ada' } as const;

function selfGrantOf(person: string): PuniGrant {
  return {
    id: `grant_self-${person}`,
    kind: 'self',
    organization,
    person,
    session: `session-${person}`,
    scopes: [],
    targets: [],
    audience: 'https://auth.example',
    depth: 0,
    asThemself: true,
    version: 1,
    expiresAt: later,
    idleUntil: later,
    state: 'active',
  };
}

/** Each port over arrays; `steps` has every lock, read and write in the order they came. */
function openPorts({
  members = [{ organization, person: 'ada', role: 'admin' }],
  selfGrants = [selfGrantOf('ada')],
}: {
  readonly members?: readonly PuniMembership[];
  readonly selfGrants?: readonly PuniGrant[];
} = {}) {
  const steps: string[] = [];
  const activity: PuniActivity[] = [];
  const step = <Answer>(name: string, answer: Answer): Promise<Answer> => {
    steps.push(name);
    return Promise.resolve(answer);
  };
  const connection: PuniScimConnection = {
    id: 'directory-1',
    organization,
    state: 'active',
    credentials: [
      { id: 'credential-1', state: 'active', expiresAt: later },
      { id: 'credential-0', state: 'revoked', expiresAt: later },
    ],
  };
  const issued = (id: string) => ({
    connection: 'directory-1',
    credential: id,
    token: `${id}.secret`,
    expiresAt: later,
  });
  const ports: PuniScimManagementPorts = {
    transactionRunner: { run: (work) => work(undefined) },
    locks: { lock: (key) => step(`lock ${key}`, undefined) },
    clock: { now: () => now },
    organizations: {
      addActivity: (row) => {
        activity.push(row);
        return step(`log ${row.action}`, undefined);
      },
    },
    sessions: {
      signedInSessionOf: (id) =>
        step('read session', { id, person: id.slice(8), expiresAt: later, signedInAt: now }),
    },
    // Every check of the actor is a use of the self grant, judged under the session policy.
    selfGrantBounds: () =>
      step('bound self grant', {
        expiresAt: later,
        idleUntil: later,
        usedIdleUntil: later,
        unusedSince: now,
      }),
    grants: {
      activeSelfGrantOf: ({ session }) =>
        step(
          'read self grant',
          selfGrants.find((grant) => grant.session === session),
        ),
      useOf: () => step('read self grant use', { madeAt: now, lastUsedAt: now }),
      recordUse: () => step('use self grant', 'recorded' as const),
      lapse: () => step('lapse self grant', 'live' as const),
      endSelfGrant: () => step('end self grant', undefined),
    },
    memberships: {
      byKey: ({ person }) =>
        step(
          'read membership',
          members.find((member) => member.person === person),
        ),
    },
    scimConnections: {
      create: () => step('create', issued('credential-1')),
      ofOrganization: () => step('read connections', [connection]),
      byKey: (key) =>
        step('read connection', key.connection === connection.id ? connection : undefined),
      issue: () => step('issue', issued('credential-2')),
      revoke: ({ credential }) => step(`revoke ${credential}`, undefined),
      decommission: () => step('decommission', 'complete' as const),
    },
    ssoConnections: {
      byId: (id) => step('read sso connection', { id, organization }),
      lock: (id) => step(`lock connection:${id}`, undefined),
      pairScim: (id) => step(`pair ${id}`, undefined),
    },
  };
  return { ports, steps, activity };
}

async function loadManagement() {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const management = await import('./index');
  const {
    createScimConnection,
    rotateScimCredential,
    decommissionScimConnection,
    listScimConnections,
    pairScimConnection,
  } = management;
  return {
    createScimConnection,
    rotateScimCredential,
    decommissionScimConnection,
    listScimConnections,
    pairScimConnection,
  };
}

const checks = [
  'read self grant',
  'read session',
  'read self grant use',
  'bound self grant',
  'use self grant',
  'read membership',
];

describe('[p10] the SCIM connections of an organization', () => {
  test('are created under the organization, taken before anything is read', async () => {
    const { createScimConnection } = await loadManagement();
    const { ports, steps, activity } = openPorts();
    const answer = await createScimConnection(ports, actor);
    expect(answer).toMatchObject({
      issued: { connection: 'directory-1', credential: 'credential-1' },
    });
    expect(steps).toEqual([
      `lock organization:${organization}`,
      ...checks,
      'create',
      'log scim-connection.create',
    ]);
    expect(activity[0]).toMatchObject({
      actor: { kind: 'person', id: 'ada' },
      session: 'session-ada',
      target: 'scim-connection:directory-1',
    });
  });

  test('rotate under the organization, taken before the connection is read, and revoke the tokens it had', async () => {
    const { rotateScimCredential } = await loadManagement();
    const { ports, steps } = openPorts();
    const answer = await rotateScimCredential(ports, { ...actor, connection: 'directory-1' });
    expect(answer).toMatchObject({ issued: { credential: 'credential-2' } });
    expect(steps).toEqual([
      `lock organization:${organization}`,
      ...checks,
      'read connection',
      'issue',
      'revoke credential-1',
      'log scim-connection.rotate',
    ]);
  });

  test('are decommissioned once checked and logged under the organization', async () => {
    const { decommissionScimConnection } = await loadManagement();
    const { ports, steps } = openPorts();
    const answer = await decommissionScimConnection(ports, { ...actor, connection: 'directory-1' });
    expect(answer).toEqual({ state: 'decommissioned' });
    expect(steps).toEqual([
      `lock organization:${organization}`,
      ...checks,
      'read connection',
      'log scim-connection.decommission',
      'decommission',
    ]);
  });

  test('are paired with an SSO connection, whose row is taken before the organization', async () => {
    const { pairScimConnection } = await loadManagement();
    const { ports, steps } = openPorts();
    const asked = {
      ...actor,
      connection: 'directory-1',
      ssoConnection: 'sso-1',
      externalIdClaim: 'preferred_username',
    };
    expect(await pairScimConnection(ports, asked)).toEqual({ paired: 'sso-1' });
    expect(steps).toEqual([
      'read sso connection',
      'lock connection:sso-1',
      `lock organization:${organization}`,
      ...checks,
      'read sso connection',
      'read connection',
      'pair sso-1',
      'log scim-connection.pair',
    ]);
  });

  test('are refused by name to a member who is no owner or admin, and to one without a live self grant', async () => {
    const management = await loadManagement();
    const asMember = openPorts({ members: [{ organization, person: 'ada', role: 'member' }] });
    const unselected = openPorts({ selfGrants: [] });
    const key = { ...actor, connection: 'directory-1' };
    const pairing = { ...key, ssoConnection: 'sso-1', externalIdClaim: 'sub' };
    for (const [{ ports, steps }, error] of [
      [asMember, 'not-permitted'],
      [unselected, 'self-grant-required'],
    ] as const) {
      const answers = [
        await management.createScimConnection(ports, actor),
        await management.listScimConnections(ports, actor),
        await management.rotateScimCredential(ports, key),
        await management.decommissionScimConnection(ports, key),
        await management.pairScimConnection(ports, pairing),
      ];
      expect(answers.map((answer) => 'refusal' in answer && answer.refusal.error)).toEqual(
        Array.from({ length: answers.length }, () => error),
      );
      const written = steps.filter((name) =>
        /^(?:create|issue|revoke|decommission|pair|log)/u.test(name),
      );
      expect(written).toEqual([]);
    }
  });

  test('refuse a connection of another organization, or none, by name', async () => {
    const { rotateScimCredential } = await loadManagement();
    const { ports, steps } = openPorts();
    const answer = await rotateScimCredential(ports, { ...actor, connection: 'directory-2' });
    expect(answer).toMatchObject({ refusal: { error: 'scim-connection-not-found' } });
    expect(steps).not.toContain('issue');
  });
});
