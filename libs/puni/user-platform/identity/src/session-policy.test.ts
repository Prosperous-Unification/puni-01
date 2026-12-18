import { describe, expect, test } from 'bun:test';
import type { PuniSessionPolicy } from '@puni-monorepo/user-platform-domain';
import type { PuniActivity, PuniMembership } from '@puni-monorepo/user-platform-ports';

const now = new Date('2026-12-15T10:00:00Z');
const hours = (count: number) => new Date(now.getTime() + count * 3_600_000);
const session = { signedInAt: hours(-1), expiresAt: hours(24) };

async function loadSessionPolicy() {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const module = await import('./index');
  return module;
}

function openPorts(role: PuniMembership['role'] | 'outsider' = 'owner') {
  const steps: string[] = [];
  const stored = new Map<string, PuniSessionPolicy>();
  const activity: PuniActivity[] = [];
  const ports = {
    transactionRunner: {
      run: <Answer>(work: (transaction: undefined) => Promise<Answer>) => work(undefined),
    },
    locks: {
      lock: (key: string) => {
        steps.push(`lock ${key}`);
        return Promise.resolve();
      },
    },
    clock: { now: () => now },
    memberships: {
      byKey: (key: { readonly organization: string; readonly person: string }) => {
        steps.push('read membership');
        return Promise.resolve(role === 'outsider' ? undefined : { ...key, role });
      },
    },
    organizations: {
      addActivity: (row: PuniActivity) => {
        steps.push('log');
        activity.push(row);
        return Promise.resolve();
      },
    },
    sessionPolicies: {
      ofOrganization: (organization: string) => {
        steps.push('read policy');
        return Promise.resolve(stored.get(organization));
      },
      set: ({ organization, ...policy }: PuniSessionPolicy & { readonly organization: string }) => {
        steps.push('set policy');
        stored.set(organization, policy);
        return Promise.resolve();
      },
    },
  };
  return { ports, steps, stored, activity };
}

describe('[p10] the session policy of an organization', () => {
  test("ends a self grant at the earliest of its session's expiry, its sign-in plus the lifetime, its last use plus the idle timeout and the idle deadline that use stored", async () => {
    const { effectiveSelfGrantExpiry } = await loadSessionPolicy();
    // Last used half an hour ago, under a day's idle timeout.
    const lastUse = { at: hours(-0.5), idleUntil: hours(23.5) };
    const long = { lifetimeSeconds: 7 * 86_400, idleTimeoutSeconds: 7 * 86_400 };
    expect(effectiveSelfGrantExpiry({ session, lastUse, now, policy: long })).toEqual({
      expiresAt: hours(24),
      idleUntil: hours(23.5),
      usedIdleUntil: hours(7 * 24 - 1),
      unusedSince: hours(-7 * 24),
    });
    const twoHours = { lifetimeSeconds: 7200, idleTimeoutSeconds: 86_400 };
    expect(effectiveSelfGrantExpiry({ session, lastUse, now, policy: twoHours })).toMatchObject({
      expiresAt: hours(1),
      idleUntil: hours(23.5),
      usedIdleUntil: hours(1),
    });
    const idleHour = { lifetimeSeconds: 86_400, idleTimeoutSeconds: 3600 };
    expect(effectiveSelfGrantExpiry({ session, lastUse, now, policy: idleHour })).toEqual({
      expiresAt: hours(23),
      idleUntil: hours(0.5),
      usedIdleUntil: hours(1),
      unusedSince: hours(-1),
    });
    expect(
      effectiveSelfGrantExpiry({ session, lastUse: undefined, now, policy: idleHour }),
    ).toMatchObject({ idleUntil: hours(1) });
  });

  test('never revives a self grant whose stored idle deadline passed before a longer idle timeout was set', async () => {
    const { effectiveSelfGrantExpiry } = await loadSessionPolicy();
    const lapsedUnder = { at: hours(-2), idleUntil: hours(-1) };
    const day = { lifetimeSeconds: 7 * 86_400, idleTimeoutSeconds: 86_400 };
    expect(
      effectiveSelfGrantExpiry({ session, lastUse: lapsedUnder, now, policy: day }).idleUntil,
    ).toEqual(hours(-1));
  });

  test("bounds a self grant by the platform's defaults where its organization has set no policy", async () => {
    const { selfGrantBoundsOf } = await loadSessionPolicy();
    const { ports } = openPorts();
    const longSession = { ...session, expiresAt: hours(30 * 24) };
    expect(
      await selfGrantBoundsOf(ports, {
        organization: 'org-1',
        session: longSession,
        lastUse: undefined,
        now,
      }),
    ).toMatchObject({ expiresAt: hours(7 * 24 - 1), idleUntil: hours(24) });
  });

  test('sets a policy within the bounds, under organization:<id> taken before it reads, and logs the change', async () => {
    const { setSessionPolicy } = await loadSessionPolicy();
    const { ports, steps, stored, activity } = openPorts();
    const asked = { lifetimeSeconds: 7200, idleTimeoutSeconds: 600 };
    const answer = await setSessionPolicy(ports, {
      organization: 'org-1',
      person: 'ada',
      session: 'session-1',
      asked,
    });
    expect(answer).toEqual({ policy: asked });
    expect(steps).toEqual([
      'lock organization:org-1',
      'read membership',
      'read policy',
      'set policy',
      'log',
    ]);
    expect(stored.get('org-1')).toEqual(asked);
    expect(activity).toEqual([
      {
        organization: 'org-1',
        actor: { kind: 'person', id: 'ada' },
        session: 'session-1',
        action: 'session-policy.set',
        target: 'organization:org-1',
        summary:
          'set the session policy from lifetime 604800 s, idle timeout 86400 s to lifetime 7200 s, idle timeout 600 s',
        at: now,
      },
    ]);
  });

  test('refuses a value outside the bounds, and a member whose role does not permit it', async () => {
    const { setSessionPolicy } = await loadSessionPolicy();
    const outside = [
      { lifetimeSeconds: 299, idleTimeoutSeconds: 600 },
      { lifetimeSeconds: 30 * 86_400 + 1, idleTimeoutSeconds: 600 },
      { lifetimeSeconds: 7200, idleTimeoutSeconds: 299 },
      { lifetimeSeconds: 7200, idleTimeoutSeconds: 7 * 86_400 + 1 },
      { lifetimeSeconds: 7200.5, idleTimeoutSeconds: 600 },
    ];
    for (const asked of outside) {
      const { ports, steps } = openPorts();
      const answer = await setSessionPolicy(ports, { organization: 'org-1', person: 'ada', asked });
      expect(answer).toMatchObject({ refusal: { error: 'session-policy-out-of-bounds' } });
      expect(steps).toEqual([]);
    }
    const edges = { lifetimeSeconds: 30 * 86_400, idleTimeoutSeconds: 300 };
    const { ports: owners } = openPorts();
    expect(
      await setSessionPolicy(owners, { organization: 'org-1', person: 'ada', asked: edges }),
    ).toEqual({ policy: edges });
    const { ports, stored, activity } = openPorts('member');
    const asked = { lifetimeSeconds: 7200, idleTimeoutSeconds: 600 };
    expect(
      await setSessionPolicy(ports, { organization: 'org-1', person: 'ada', asked }),
    ).toMatchObject({ refusal: { error: 'not-permitted' } });
    expect(stored.size).toBe(0);
    expect(activity).toEqual([]);
  });

  test("shows a member the organization's policy, the defaults where it has none, and no one else", async () => {
    const { sessionPolicyShownTo } = await loadSessionPolicy();
    const { ports, stored } = openPorts('member');
    const asked = { organization: 'org-1', person: 'ada' };
    expect(await sessionPolicyShownTo(ports, asked)).toEqual({
      policy: { lifetimeSeconds: 604_800, idleTimeoutSeconds: 86_400 },
    });
    stored.set('org-1', { lifetimeSeconds: 7200, idleTimeoutSeconds: 600 });
    expect(await sessionPolicyShownTo(ports, asked)).toEqual({
      policy: { lifetimeSeconds: 7200, idleTimeoutSeconds: 600 },
    });
    const { ports: outsiders } = openPorts('outsider');
    expect(await sessionPolicyShownTo(outsiders, asked)).toMatchObject({
      refusal: { error: 'not-a-member' },
    });
  });
});
