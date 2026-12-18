import { describe, expect, test } from 'bun:test';
import { rejects } from 'node:assert/strict';
import {
  cappedEndOf,
  idleEndOf,
  platformSessionPolicy,
  type PuniGrant,
  type PuniSessionPolicy,
} from '@puni-monorepo/user-platform-domain';
import type { PuniSignedInSession } from '@puni-monorepo/user-platform-ports';
import type { PuniSelectionPorts } from './index';

const now = new Date('2026-12-15T10:00:00Z');
const later = new Date('2026-12-16T10:00:00Z');
const signedInAt = new Date('2026-12-15T09:00:00Z');
const asked = { person: 'ada', session: 'session-1', organization: 'org-1' } as const;
const key = { session: 'session-1', organization: 'org-1' };
const hoursAfterNow = (hours: number) => new Date(now.getTime() + hours * 3_600_000);

const ownSession: PuniSignedInSession = {
  id: 'session-1',
  person: 'ada',
  signedInAt,
  expiresAt: later,
  ssoConnection: 'sso-1',
};

interface StoredGrant {
  grant: PuniGrant;
  lastUsedAt: Date;
}

/** In-memory ports whose grant writes are conditional as the store's are. */
function openPorts({
  stored = [ownSession],
  isMember = true,
  policy = platformSessionPolicy,
}: {
  readonly stored?: readonly PuniSignedInSession[];
  readonly isMember?: boolean;
  readonly policy?: PuniSessionPolicy;
} = {}) {
  const locks: string[] = [];
  const rows: StoredGrant[] = [];
  const uses: [string, Date][] = [];
  const lapses: string[] = [];
  const ends: string[] = [];
  const sessions = new Map(stored.map((session) => [session.id, session]));
  let count = 0;
  const clock = { now };
  const settings = { policy };
  const rowOf = (id: string) => rows.find(({ grant }) => grant.id === id);
  const ports: PuniSelectionPorts = {
    transactionRunner: { run: (work) => work(undefined) },
    locks: {
      lock: (lockKey) => {
        locks.push(lockKey);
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
    sessions: {
      signedInSessionOf: (id) => Promise.resolve(sessions.get(id)),
    },
    memberships: {
      byKey: (membership) =>
        Promise.resolve(isMember ? { ...membership, role: 'member' } : undefined),
    },
    grants: {
      add: (grant) => {
        rows.push({ grant, lastUsedAt: clock.now });
        return Promise.resolve();
      },
      replace: (grant) => {
        const row = rowOf(grant.id);
        if (row?.grant.version !== grant.version - 1) return Promise.resolve('stale');
        row.grant = grant;
        return Promise.resolve('replaced');
      },
      recordUse: ({ id, at, idleUntil, expiresAt }) => {
        const row = rowOf(id);
        const { grant } = row ?? {};
        if (!row || grant?.state !== 'active' || grant.expiresAt <= at || grant.idleUntil <= at) {
          return Promise.resolve('idle');
        }
        uses.push([id, at]);
        row.lastUsedAt = at;
        row.grant = {
          ...grant,
          idleUntil: idleUntil ?? grant.idleUntil,
          expiresAt: expiresAt ?? grant.expiresAt,
        };
        return Promise.resolve('recorded');
      },
      endSelfGrant: ({ id, at }) => {
        const row = rowOf(id);
        if (row?.grant.state === 'active') {
          ends.push(id);
          const ended = { state: 'revoked', expiresAt: at, idleUntil: at } as const;
          row.grant = { ...row.grant, ...ended, version: row.grant.version + 1 };
        }
        return Promise.resolve();
      },
      lapse: ({ id, at, unusedSince }) => {
        const row = rowOf(id);
        const isIdle = row && (row.grant.idleUntil <= at || row.lastUsedAt <= unusedSince);
        if (row?.grant.state !== 'active' || !isIdle) return Promise.resolve('live');
        lapses.push(id);
        row.grant = { ...row.grant, state: 'revoked', version: row.grant.version + 1 };
        return Promise.resolve('lapsed');
      },
      activeSelfGrantOf: ({ session: id, organization }) =>
        Promise.resolve(
          rows.find(
            ({ grant }) =>
              grant.session === id &&
              grant.organization === organization &&
              grant.state === 'active',
          )?.grant,
        ),
      useOf: (id) => {
        const row = rowOf(id);
        return Promise.resolve(row && { madeAt: now, lastUsedAt: row.lastUsedAt });
      },
      lastSelfGrantUseOf: ({ session: id, organization }) => {
        const latest = rows
          .filter(({ grant }) => grant.session === id && grant.organization === organization)
          .toSorted((one, other) => other.lastUsedAt.getTime() - one.lastUsedAt.getTime())[0];
        return Promise.resolve(
          latest && { at: latest.lastUsedAt, idleUntil: latest.grant.idleUntil },
        );
      },
    },
    // As identity's effectiveSelfGrantExpiry, which this library does not reach.
    selfGrantBounds: ({ session, lastUse, now: at }) => {
      const { policy: current } = settings;
      const from = session.signedInAt;
      const lifetimeEnd = new Date(from.getTime() + current.lifetimeSeconds * 1000);
      const usedIdleUntil = idleEndOf({ lastUse: at, policy: current, expiresAt: lifetimeEnd });
      const idleEnds = lastUse
        ? [idleEndOf({ lastUse: lastUse.at, policy: current }), lastUse.idleUntil]
        : [usedIdleUntil];
      return Promise.resolve({
        expiresAt: cappedEndOf({ from, asked: session.expiresAt, policy: current }),
        idleUntil: new Date(Math.min(...idleEnds.map((end) => end.getTime()))),
        usedIdleUntil,
        unusedSince: new Date(at.getTime() - current.idleTimeoutSeconds * 1000),
      });
    },
    selfGrantAudience: 'http://auth.example.test',
    selfGrantRefusal: () => Promise.resolve(undefined),
  };
  return { ports, locks, rows, uses, lapses, ends, sessions, clock, settings };
}

async function loadSelection() {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { admitBySelfGrant, selectOrganization } = await import('./index');
  return { admitBySelfGrant, selectOrganization };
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
    expect(opened.rows).toHaveLength(1);
  });

  test('takes the organization and then the session before it reads either', async () => {
    const { selectOrganization } = await loadSelection();
    const opened = openPorts();
    const { sessions } = opened.ports;
    opened.ports = {
      ...opened.ports,
      sessions: {
        ...sessions,
        signedInSessionOf: (id) => {
          expect(opened.locks).toEqual(['organization:org-1', 'session:session-1']);
          return sessions.signedInSessionOf(id);
        },
      },
    };
    await selectOrganization(opened.ports, asked);
    expect(opened.locks).toEqual(['organization:org-1', 'session:session-1']);
  });

  test("refuses a session that no longer lives, has expired or is another person's, and a non-member", async () => {
    const { selectOrganization } = await loadSelection();
    const sessions = [[], [{ ...ownSession, expiresAt: now }], [{ ...ownSession, person: 'bob' }]];
    for (const stored of sessions) {
      const opened = openPorts({ stored });
      const answer = await selectOrganization(opened.ports, asked);
      expect(answer).toMatchObject({ refusal: { error: 'session-required' } });
      expect(opened.rows).toEqual([]);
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
    expect(opened.rows).toEqual([]);
  });

  test('a self grant is live only while its session row lives, and not past the idle time its row holds', async () => {
    const { admitBySelfGrant, selectOrganization } = await loadSelection();
    const opened = openPorts({ policy: { lifetimeSeconds: 86_400, idleTimeoutSeconds: 3600 } });
    await selectOrganization(opened.ports, asked);
    expect((await admitBySelfGrant(opened.ports, key))?.id).toBe('grant_1');
    opened.clock.now = hoursAfterNow(1);
    expect(await admitBySelfGrant(opened.ports, key)).toBeUndefined();
    opened.clock.now = now;
    opened.sessions.delete('session-1');
    expect(await admitBySelfGrant(opened.ports, key)).toBeUndefined();
  });

  test('a session renewed since its selection has its self grant renewed with it, never an expired one', async () => {
    const { admitBySelfGrant, selectOrganization } = await loadSelection();
    const opened = openPorts({ policy: { lifetimeSeconds: 604_800, idleTimeoutSeconds: 604_800 } });
    await selectOrganization(opened.ports, asked);
    const renewed = new Date('2026-12-18T10:00:00Z');
    opened.sessions.set('session-1', { ...ownSession, expiresAt: renewed });
    opened.clock.now = new Date('2026-12-17T10:00:00Z');
    expect(await admitBySelfGrant(opened.ports, key)).toBeUndefined();

    const again = await selectOrganization(opened.ports, asked);
    expect(again).toMatchObject({
      grant: {
        id: 'grant_1',
        version: 2,
        expiresAt: renewed,
        idleUntil: hoursAfterNow(7 * 24 - 1),
      },
    });
    expect(opened.rows).toHaveLength(1);
    expect((await admitBySelfGrant(opened.ports, key))?.id).toBe('grant_1');
  });

  test('moves a held self grant made for another audience to the one configured now, by a versioned replace under its locks', async () => {
    const { selectOrganization } = await loadSelection();
    const opened = openPorts();
    await selectOrganization(opened.ports, asked);
    const gateway = 'https://gw.example.test';
    const stored = opened.ports.grants;
    opened.ports = {
      ...opened.ports,
      selfGrantAudience: gateway,
      grants: {
        ...stored,
        replace: (grant) => {
          expect(opened.locks.slice(-2)).toEqual(['organization:org-1', 'session:session-1']);
          return stored.replace(grant);
        },
      },
    };
    const moved = { grant: { id: 'grant_1', audience: gateway, version: 2 } };
    expect(await selectOrganization(opened.ports, asked)).toMatchObject(moved);
    expect(opened.rows.map(({ grant }) => [grant.audience, grant.version])).toEqual([[gateway, 2]]);
    expect(await selectOrganization(opened.ports, asked)).toMatchObject(moved);
    opened.ports = { ...opened.ports, selfGrantAudience: 'https://gw-2.example.test' };
    opened.ports = {
      ...opened.ports,
      grants: { ...stored, replace: () => Promise.resolve('stale') },
    };
    await rejects(selectOrganization(opened.ports, asked), {
      message: `the grant grant_1 was changed under its organization's lock, so the change asked under it is rolled back`,
    });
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
    opened.clock.now = hoursAfterNow(1);
    await selectOrganization(opened.ports, asked);
    expect(opened.uses).toEqual([
      ['grant_1', now],
      ['grant_1', hoursAfterNow(1)],
    ]);
  });

  test("ends a self grant at its sign-in plus the organization's lifetime, before its session's expiry", async () => {
    const { selectOrganization } = await loadSelection();
    const opened = openPorts({ policy: { lifetimeSeconds: 7200, idleTimeoutSeconds: 86_400 } });
    // Signed in an hour before now, so the two hours end an hour after it.
    expect(await selectOrganization(opened.ports, asked)).toMatchObject({
      grant: { expiresAt: hoursAfterNow(1), idleUntil: hoursAfterNow(1) },
    });
    opened.clock.now = hoursAfterNow(1);
    expect(await selectOrganization(opened.ports, asked)).toMatchObject({
      refusal: { error: 'session-lifetime-ended' },
    });
    const fresh = openPorts({
      policy: { lifetimeSeconds: 7200, idleTimeoutSeconds: 86_400 },
      stored: [{ ...ownSession, signedInAt: new Date('2026-12-15T07:00:00Z') }],
    });
    expect(await selectOrganization(fresh.ports, asked)).toMatchObject({
      refusal: { error: 'session-lifetime-ended' },
    });
    expect(fresh.rows).toEqual([]);
  });

  test('lapses a self grant unused for the idle timeout, refuses it and makes the session no other there', async () => {
    const { selectOrganization } = await loadSelection();
    const opened = openPorts({ policy: { lifetimeSeconds: 86_400, idleTimeoutSeconds: 3600 } });
    await selectOrganization(opened.ports, asked);
    opened.clock.now = hoursAfterNow(0.5);
    expect(await selectOrganization(opened.ports, asked)).toMatchObject({
      grant: { idleUntil: hoursAfterNow(1.5) },
    });
    opened.clock.now = hoursAfterNow(1.5);
    expect(await selectOrganization(opened.ports, asked)).toMatchObject({
      refusal: { error: 'self-grant-lapsed' },
    });
    expect(opened.lapses).toEqual(['grant_1']);
    expect(await selectOrganization(opened.ports, asked)).toMatchObject({
      refusal: { error: 'self-grant-lapsed' },
    });
    expect(opened.rows.map(({ grant }) => grant.state)).toEqual(['revoked']);
  });
});

describe('[p10] admission by a self grant', () => {
  test('admits a live self grant and moves its last use, and admits nothing where there is none', async () => {
    const { admitBySelfGrant, selectOrganization } = await loadSelection();
    const opened = openPorts();
    expect(await admitBySelfGrant(opened.ports, key)).toBeUndefined();
    expect(opened.uses).toEqual([]);
    await selectOrganization(opened.ports, asked);
    opened.clock.now = hoursAfterNow(2);
    expect((await admitBySelfGrant(opened.ports, key))?.id).toBe('grant_1');
    expect(opened.uses.at(-1)).toEqual(['grant_1', hoursAfterNow(2)]);
    const elsewhere = { ...key, organization: 'org-2' };
    expect(await admitBySelfGrant(opened.ports, elsewhere)).toBeUndefined();
  });

  test('admits nothing where the store finds the grant not live at the write, as after a revocation', async () => {
    const { admitBySelfGrant, selectOrganization } = await loadSelection();
    const opened = openPorts();
    await selectOrganization(opened.ports, asked);
    const idle = () => Promise.resolve('idle' as const);
    const admission = opened.ports;
    expect(
      await admitBySelfGrant(
        { ...admission, grants: { ...admission.grants, recordUse: idle } },
        key,
      ),
    ).toBeUndefined();
    opened.ports = { ...opened.ports, grants: { ...opened.ports.grants, recordUse: idle } };
    expect(await selectOrganization(opened.ports, asked)).toMatchObject({
      refusal: { error: 'self-grant-lapsed' },
    });
  });

  test("applies the organization's policy as it is now at the next use: a shorter lifetime and idle timeout", async () => {
    const { admitBySelfGrant, selectOrganization } = await loadSelection();
    const opened = openPorts();
    await selectOrganization(opened.ports, asked);
    opened.settings.policy = { lifetimeSeconds: 7200, idleTimeoutSeconds: 1800 };
    opened.clock.now = hoursAfterNow(0.25);
    expect(await admitBySelfGrant(opened.ports, key)).toMatchObject({
      expiresAt: hoursAfterNow(1),
      idleUntil: hoursAfterNow(0.75),
    });
    opened.clock.now = hoursAfterNow(0.75);
    expect(await admitBySelfGrant(opened.ports, key)).toBeUndefined();
    expect(opened.lapses).toEqual(['grant_1']);
  });

  test('answers alike at every use a self grant past its stored idle deadline when a longer idle timeout came after it: it lapsed then', async () => {
    const { admitBySelfGrant, selectOrganization } = await loadSelection();
    const hourIdle = { lifetimeSeconds: 86_400, idleTimeoutSeconds: 3600 };
    const dayIdle = { lifetimeSeconds: 86_400, idleTimeoutSeconds: 86_400 };
    const lapsedRefusal = { refusal: { error: 'self-grant-lapsed' } };
    for (const isAdmittedFirst of [true, false]) {
      const opened = openPorts({ policy: hourIdle });
      await selectOrganization(opened.ports, asked);
      opened.settings.policy = dayIdle;
      opened.clock.now = hoursAfterNow(1.5);
      if (isAdmittedFirst) expect(await admitBySelfGrant(opened.ports, key)).toBeUndefined();
      expect(await selectOrganization(opened.ports, asked)).toMatchObject(lapsedRefusal);
      expect(await admitBySelfGrant(opened.ports, key)).toBeUndefined();
      expect(opened.lapses).toEqual(['grant_1']);
      expect(opened.rows.map(({ grant }) => grant.state)).toEqual(['revoked']);
    }
    const before = openPorts({ policy: hourIdle });
    await selectOrganization(before.ports, asked);
    before.settings.policy = dayIdle;
    before.clock.now = hoursAfterNow(0.5);
    expect(await admitBySelfGrant(before.ports, key)).toMatchObject({
      idleUntil: hoursAfterNow(24.5),
    });
  });

  test("ends a self grant for good at a use past the organization's lifetime, and at its stored deadline where none came: a longer lifetime revives it on no path", async () => {
    const { admitBySelfGrant, selectOrganization } = await loadSelection();
    const twoHours = { lifetimeSeconds: 7200, idleTimeoutSeconds: 86_400 };
    const lapsedRefusal = { refusal: { error: 'self-grant-lapsed' } };
    // Signed in an hour before now, so two hours end an hour after it.
    const used = openPorts();
    await selectOrganization(used.ports, asked);
    used.settings.policy = twoHours;
    used.clock.now = hoursAfterNow(1.5);
    expect(await admitBySelfGrant(used.ports, key)).toBeUndefined();
    expect(used.ends).toEqual(['grant_1']);
    used.settings.policy = platformSessionPolicy;
    expect(await selectOrganization(used.ports, asked)).toMatchObject(lapsedRefusal);
    expect(await admitBySelfGrant(used.ports, key)).toBeUndefined();
    expect(used.rows).toHaveLength(1);

    const unused = openPorts({ policy: twoHours });
    await selectOrganization(unused.ports, asked);
    unused.settings.policy = platformSessionPolicy;
    unused.clock.now = hoursAfterNow(1.5);
    expect(await selectOrganization(unused.ports, asked)).toMatchObject(lapsedRefusal);
    expect(await admitBySelfGrant(unused.ports, key)).toBeUndefined();
    expect(unused.rows.map(({ grant }) => grant.state)).toEqual(['revoked']);
  });

  test('records a use where one came between its finding the grant idle and the lapse, which finds it live', async () => {
    const { admitBySelfGrant, selectOrganization } = await loadSelection();
    const opened = openPorts({ policy: { lifetimeSeconds: 86_400, idleTimeoutSeconds: 3600 } });
    await selectOrganization(opened.ports, asked);
    const ports = opened.ports;
    const { lapse, recordUse } = ports.grants;
    const between = hoursAfterNow(0.99);
    ports.grants.lapse = async (due) => {
      expect(await recordUse({ id: due.id, at: between, idleUntil: hoursAfterNow(1.99) })).toBe(
        'recorded',
      );
      return lapse(due);
    };
    opened.clock.now = hoursAfterNow(1.01);
    expect((await admitBySelfGrant(ports, key))?.state).toBe('active');
    expect(opened.lapses).toEqual([]);
    expect(opened.uses.at(-1)).toEqual(['grant_1', hoursAfterNow(1.01)]);
  });
});
