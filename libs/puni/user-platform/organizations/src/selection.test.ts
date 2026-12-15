import { rejects } from 'node:assert/strict';
import { describe, expect, test } from 'bun:test';
import type { PuniGrant } from '@puni-monorepo/user-platform-domain';
import type { PuniSession } from '@puni-monorepo/user-platform-ports';
import type { PuniSelectionPorts } from './index';

const now = new Date('2026-12-15T10:00:00Z');
const later = new Date('2026-12-16T10:00:00Z');
const asked = { person: 'ada', session: 'session-1', organization: 'org-1' } as const;

const ownSession = { id: 'session-1', person: 'ada', expiresAt: later, ssoConnection: 'sso-1' };

function openPorts({
  stored = [ownSession],
  isMember = true,
}: { readonly stored?: readonly PuniSession[]; readonly isMember?: boolean } = {}) {
  const locks: string[] = [];
  const grants: PuniGrant[] = [];
  const uses: [string, Date][] = [];
  const sessions = new Map(stored.map((session) => [session.id, session]));
  let count = 0;
  const clock = { now };
  const ports: PuniSelectionPorts = {
    transactionRunner: { run: (work) => work(undefined) },
    locks: {
      lock: (key) => {
        locks.push(key);
        return Promise.resolve();
      },
    },
    clock: { now: () => clock.now },
    ids: {
      unique: () => {
        count += 1;
        return String(count);
      },
    },
    sessions: { byId: (id) => Promise.resolve(sessions.get(id)) },
    memberships: {
      byKey: (key) => Promise.resolve(isMember ? { ...key, role: 'member' } : undefined),
    },
    grants: {
      add: (grant) => {
        grants.push(grant);
        return Promise.resolve();
      },
      replace: (grant) => {
        const index = grants.findIndex(({ id }) => id === grant.id);
        if (grants[index]?.version !== grant.version - 1) return Promise.resolve('stale');
        grants.splice(index, 1, grant);
        return Promise.resolve('replaced');
      },
      recordUse: ({ id, at }) => {
        uses.push([id, at]);
        return Promise.resolve('recorded');
      },
      activeSelfGrantOf: ({ session: id, organization }) =>
        Promise.resolve(
          grants.find((grant) => grant.session === id && grant.organization === organization),
        ),
    },
    selfGrantAudience: 'http://auth.example.test',
    selfGrantRefusal: () => Promise.resolve(undefined),
  };
  return { ports, locks, grants, uses, sessions, clock };
}

async function loadSelection() {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { liveSelfGrantOf, selectOrganization } = await import('./index');
  return { liveSelfGrantOf, selectOrganization };
}

describe('[p10] organization selection', () => {
  test("makes one self grant per session and organization, which carries the session's SSO connection and ends with it", async () => {
    const { selectOrganization } = await loadSelection();
    const opened = openPorts();
    const first = await selectOrganization(opened.ports, asked);
    expect(first).toEqual({
      grant: {
        id: 'grant_1',
        kind: 'self',
        organization: 'org-1',
        person: 'ada',
        session: 'session-1',
        ssoConnection: 'sso-1',
        scopes: [],
        targets: [],
        audience: 'http://auth.example.test',
        depth: 0,
        asThemself: false,
        version: 1,
        expiresAt: later,
        idleUntil: later,
        state: 'active',
      },
    });
    expect(await selectOrganization(opened.ports, asked)).toEqual(first);
    expect(opened.grants).toHaveLength(1);
  });

  test('takes the organization and then the session before it reads either', async () => {
    const { selectOrganization } = await loadSelection();
    const opened = openPorts();
    const { sessions } = opened.ports;
    opened.ports = {
      ...opened.ports,
      sessions: {
        byId: (id) => {
          expect(opened.locks).toEqual(['organization:org-1', 'session:session-1']);
          return sessions.byId(id);
        },
      },
    };
    await selectOrganization(opened.ports, asked);
    expect(opened.locks).toEqual(['organization:org-1', 'session:session-1']);
  });

  test("refuses a session that no longer lives, has expired or is another person's, and a non-member", async () => {
    const { selectOrganization } = await loadSelection();
    const sessions = [
      [],
      [{ id: 'session-1', person: 'ada', expiresAt: now }],
      [{ id: 'session-1', person: 'bob', expiresAt: later }],
    ];
    for (const stored of sessions) {
      const opened = openPorts({ stored });
      const answer = await selectOrganization(opened.ports, asked);
      expect(answer).toMatchObject({ refusal: { error: 'session-required' } });
      expect(opened.grants).toEqual([]);
    }
    const outsider = openPorts({ isMember: false });
    expect(await selectOrganization(outsider.ports, asked)).toMatchObject({
      refusal: { error: 'not-a-member' },
    });
  });

  test("passes on the session's own refusal, such as its confinement to another organization", async () => {
    const { selectOrganization } = await loadSelection();
    const opened = openPorts();
    const confined = { error: 'sso-session-confined', error_description: 'elsewhere' };
    opened.ports = { ...opened.ports, selfGrantRefusal: () => Promise.resolve(confined) };
    expect(await selectOrganization(opened.ports, asked)).toEqual({ refusal: confined });
    expect(opened.grants).toEqual([]);
  });

  test('a self grant is live only while its session row lives', async () => {
    const { liveSelfGrantOf, selectOrganization } = await loadSelection();
    const opened = openPorts();
    await selectOrganization(opened.ports, asked);
    const key = { session: 'session-1', organization: 'org-1' };
    expect((await liveSelfGrantOf(opened.ports, key))?.id).toBe('grant_1');
    opened.sessions.delete('session-1');
    expect(await liveSelfGrantOf(opened.ports, key)).toBeUndefined();
  });

  test('a session renewed since its selection has its self grant renewed with it, never an expired one', async () => {
    const { liveSelfGrantOf, selectOrganization } = await loadSelection();
    const opened = openPorts();
    await selectOrganization(opened.ports, asked);
    const renewed = new Date('2026-12-18T10:00:00Z');
    opened.sessions.set('session-1', { ...ownSession, expiresAt: renewed });
    opened.clock.now = new Date('2026-12-17T10:00:00Z');
    const key = { session: 'session-1', organization: 'org-1' };
    expect(await liveSelfGrantOf(opened.ports, key)).toBeUndefined();

    const again = await selectOrganization(opened.ports, asked);
    expect(again).toMatchObject({
      grant: { id: 'grant_1', version: 2, expiresAt: renewed, idleUntil: renewed },
    });
    expect(opened.grants).toHaveLength(1);
    expect((await liveSelfGrantOf(opened.ports, key))?.id).toBe('grant_1');
  });

  test('moves the last use of the self grant it makes, answers or renews, under its locks', async () => {
    const { selectOrganization } = await loadSelection();
    const opened = openPorts();
    const stored = opened.ports.grants;
    opened.ports = {
      ...opened.ports,
      grants: {
        ...opened.ports.grants,
        recordUse: (use) => {
          expect(opened.locks.slice(-2)).toEqual(['organization:org-1', 'session:session-1']);
          return stored.recordUse(use);
        },
      },
    };
    await selectOrganization(opened.ports, asked);
    opened.clock.now = new Date('2026-12-15T11:00:00Z');
    await selectOrganization(opened.ports, asked);
    expect(opened.uses).toEqual([
      ['grant_1', now],
      ['grant_1', new Date('2026-12-15T11:00:00Z')],
    ]);
  });
});

describe('[p10] admission by a self grant', () => {
  const key = { session: 'session-1', organization: 'org-1' };

  async function loadAdmission() {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { admitBySelfGrant, selectOrganization } = await import('./index');
    return { admitBySelfGrant, selectOrganization };
  }

  test('admits a live self grant and moves its last use, and admits nothing where there is none', async () => {
    const { admitBySelfGrant, selectOrganization } = await loadAdmission();
    const opened = openPorts();
    expect(await admitBySelfGrant(opened.ports, key)).toBeUndefined();
    expect(opened.uses).toEqual([]);
    await selectOrganization(opened.ports, asked);
    opened.clock.now = new Date('2026-12-15T12:00:00Z');
    expect((await admitBySelfGrant(opened.ports, key))?.id).toBe('grant_1');
    expect(opened.uses.at(-1)).toEqual(['grant_1', new Date('2026-12-15T12:00:00Z')]);
    expect(await admitBySelfGrant(opened.ports, { ...key, organization: 'org-2' })).toBeUndefined();
  });

  test('admits nothing where the store finds the grant not live at the write, as after a revocation', async () => {
    const { admitBySelfGrant, selectOrganization } = await loadAdmission();
    const opened = openPorts();
    await selectOrganization(opened.ports, asked);
    const idle = () => Promise.resolve('idle' as const);
    opened.ports = { ...opened.ports, grants: { ...opened.ports.grants, recordUse: idle } };
    expect(await admitBySelfGrant(opened.ports, key)).toBeUndefined();
    await rejects(selectOrganization(opened.ports, asked), /not live/);
  });
});
