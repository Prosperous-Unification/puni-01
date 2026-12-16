import { describe, expect, test } from 'bun:test';
import type {
  PuniActivity,
  PuniMembership,
  PuniRecovery,
  PuniRolloutState,
} from '@puni-monorepo/user-platform-ports';
import type { PuniRecoveryAdmission } from './recovery';

const now = new Date('2026-12-16T10:00:00Z');
const later = new Date('2026-12-17T10:00:00Z');
const organization = 'org-1';

function openWorld({
  state = 'enforced',
  role = 'owner',
}: {
  readonly state?: PuniRolloutState;
  readonly role?: PuniMembership['role'];
} = {}) {
  const steps: string[] = [];
  const opened: PuniRecovery[] = [];
  const activity: PuniActivity[] = [];
  const ports = {
    transactionRunner: { run: <T>(work: (transaction: unknown) => Promise<T>) => work(undefined) },
    locks: {
      lock: (key: string) => {
        steps.push(`lock ${key}`);
        return Promise.resolve();
      },
    },
    clock: { now: () => now },
    memberships: {
      byKey: ({ person }: { readonly person: string }) => {
        steps.push('read role');
        return Promise.resolve({ organization, person, role });
      },
    },
    rollouts: {
      stateOf: () => {
        steps.push('read state');
        return Promise.resolve(state);
      },
    },
    sessions: {
      byId: (id: string) =>
        Promise.resolve(id === 'session-ada' ? { id, person: 'ada', expiresAt: later } : undefined),
    },
    recoveries: {
      open: (recovery: PuniRecovery) => {
        steps.push('open');
        opened.push(recovery);
        return Promise.resolve();
      },
    },
    organizations: {
      addActivity: (row: PuniActivity) => {
        steps.push(`log ${row.action}`);
        activity.push(row);
        return Promise.resolve();
      },
    },
  };
  return { ports, steps, opened, activity };
}

const asked = { organization, person: 'ada', session: 'session-ada' } as const;

describe('[p10] an owner’s recovery', () => {
  test('takes organization:<id> before it reads, opens for one hour, and leaves a recovery row and a row of the log', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { openRecovery } = await import('./index');
    const world = openWorld();
    const endsAt = new Date(now.getTime() + 3_600_000);
    expect(await openRecovery(world.ports, asked)).toEqual({
      recovery: { organization, endsAt: endsAt.toISOString() },
    });
    expect(world.steps).toEqual([
      `lock organization:${organization}`,
      'read role',
      'read state',
      'open',
      'log recovery.open',
    ]);
    expect(world.opened).toEqual([
      { organization, owner: 'ada', session: 'session-ada', openedAt: now, endsAt },
    ]);
    expect(world.activity).toMatchObject([
      { organization, actor: { kind: 'person', id: 'ada' }, session: 'session-ada' },
    ]);
  });

  test('is refused by name to one who is no owner, while nothing is enforced, and to a session not theirs', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { openRecovery } = await import('./index');
    const cases = [
      [{ role: 'admin' }, asked, 'not-permitted'],
      [{ state: 'available' }, asked, 'enforcement-not-on'],
      [{}, { ...asked, session: 'session-bob' }, 'session-required'],
    ] as const;
    for (const [world, request, error] of cases) {
      const opened = openWorld(world);
      expect([error, await openRecovery(opened.ports, request)]).toMatchObject([
        error,
        { refusal: { error } },
      ]);
      expect(opened.opened).toEqual([]);
      expect(opened.activity).toEqual([]);
    }
  });
});

describe('[p10] the session a recovery made', () => {
  const signedInAt = new Date(now.getTime() - 60_000);
  const recovery: PuniRecovery = {
    organization,
    owner: 'ada',
    session: 'session-recovery',
    openedAt: signedInAt,
    endsAt: new Date(now.getTime() + 3_000_000),
  };
  const portsOf = (opened: PuniRecovery | undefined, at = now) => ({
    clock: { now: () => at },
    sessions: {
      signedInSessionOf: (id: string) =>
        Promise.resolve({
          id,
          person: 'ada',
          signedInAt,
          expiresAt: later,
          isForRecovery: id === 'session-recovery',
        }),
    },
    recoveries: { latestOfSession: () => Promise.resolve(opened) },
  });
  const refusalOf = async (
    opened: PuniRecovery | undefined,
    admission: PuniRecoveryAdmission,
    { session = 'session-recovery', at = now } = {},
  ) => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { recoverySessionRefusal } = await import('./index');
    return (await recoverySessionRefusal(portsOf(opened, at), { session, admission }))?.error;
  };
  const settings = { asks: 'sso-settings', organization } as const;

  test('reads itself and confirms its link, and asks nothing else until it is confirmed', async () => {
    expect(await refusalOf(undefined, { asks: 'confirmation' })).toBeUndefined();
    expect(await refusalOf(undefined, { asks: 'ending' })).toBeUndefined();
    expect(await refusalOf(undefined, { asks: 'own-session' })).toBeUndefined();
    expect(await refusalOf(undefined, settings)).toBe('recovery-session-confined');
    expect(await refusalOf(undefined, { asks: 'anything' })).toBe('recovery-session-confined');
  });

  test("once confirmed, reads itself and changes the SSO settings of its recovery's organization alone", async () => {
    expect(await refusalOf(recovery, settings)).toBeUndefined();
    expect(await refusalOf(recovery, { asks: 'own-session' })).toBeUndefined();
    expect(await refusalOf(recovery, { asks: 'sso-settings', organization: 'org-2' })).toBe(
      'recovery-session-confined',
    );
    expect(await refusalOf(recovery, { asks: 'anything' })).toBe('recovery-session-confined');
  });

  test('asks nothing after its hour, or once its link is too old to confirm, but its end', async () => {
    const ended = { ...recovery, endsAt: now };
    expect(await refusalOf(ended, settings)).toBe('recovery-ended');
    expect(await refusalOf(ended, { asks: 'anything' })).toBe('recovery-ended');
    expect(await refusalOf(ended, { asks: 'own-session' })).toBe('recovery-ended');
    expect(await refusalOf(ended, { asks: 'ending' })).toBeUndefined();
    const lateAt = new Date(signedInAt.getTime() + 15 * 60_000);
    expect(await refusalOf(undefined, { asks: 'confirmation' }, { at: lateAt })).toBe(
      'recovery-ended',
    );
  });

  test('confines no session another sign-in made', async () => {
    expect(
      await refusalOf(undefined, { asks: 'anything' }, { session: 'session-ada' }),
    ).toBeUndefined();
  });
});
