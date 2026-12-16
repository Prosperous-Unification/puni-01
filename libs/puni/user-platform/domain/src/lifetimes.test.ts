import { describe, expect, test } from 'bun:test';

const from = new Date('2026-12-15T10:00:00Z');
const hours = (count: number) => new Date(from.getTime() + count * 3_600_000);
const days = (count: number) => hours(count * 24);

async function loadLifetimes() {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const lifetimes = await import('./lifetimes');
  return lifetimes;
}

describe('[p10] the lifetimes of grants', () => {
  test('a delegation lasts 24 hours unless asked otherwise, and at most 30 days', async () => {
    const { delegationDefaultSeconds, delegationMostSeconds, platformSessionPolicy } =
      await loadLifetimes();
    expect(delegationDefaultSeconds).toBe(86_400);
    expect(delegationMostSeconds).toBe(30 * 86_400);
    expect(platformSessionPolicy).toEqual({
      lifetimeSeconds: 7 * 86_400,
      idleTimeoutSeconds: 86_400,
    });
  });

  test("cuts what is asked to the organization's lifetime where that is shorter", async () => {
    const { cappedEndOf, platformSessionPolicy } = await loadLifetimes();
    const twoDays = { lifetimeSeconds: 2 * 86_400, idleTimeoutSeconds: 3600 };
    expect(cappedEndOf({ from, asked: days(7), policy: twoDays })).toEqual(days(2));
    expect(cappedEndOf({ from, asked: hours(5), policy: twoDays })).toEqual(hours(5));
    // The platform's lifetime holds where the organization has no policy of its own.
    expect(cappedEndOf({ from, asked: days(20), policy: platformSessionPolicy })).toEqual(days(7));
  });

  test('never lets a child outlive its parent, whichever of the limits is first', async () => {
    const { cappedEndOf, platformSessionPolicy } = await loadLifetimes();
    const policy = platformSessionPolicy;
    expect(cappedEndOf({ from, asked: days(3), policy, parentEnds: hours(30) })).toEqual(hours(30));
    expect(cappedEndOf({ from, asked: hours(2), policy, parentEnds: hours(30) })).toEqual(hours(2));
    const oneDay = { lifetimeSeconds: 86_400, idleTimeoutSeconds: 3600 };
    expect(cappedEndOf({ from, asked: days(3), policy: oneDay, parentEnds: days(2) })).toEqual(
      days(1),
    );
  });

  test('lapses a grant the idle timeout after its last use, and never after it ends', async () => {
    const { idleEndOf, isIdleLapsed } = await loadLifetimes();
    const policy = { lifetimeSeconds: 7 * 86_400, idleTimeoutSeconds: 3600 };
    expect(idleEndOf({ lastUse: from, policy, expiresAt: days(1) })).toEqual(hours(1));
    expect(idleEndOf({ lastUse: hours(23.5), policy, expiresAt: days(1) })).toEqual(days(1));
    const grant = { idleUntil: hours(1) };
    expect(isIdleLapsed(grant, hours(0.99))).toBe(false);
    expect(isIdleLapsed(grant, hours(1))).toBe(true);
    expect(isIdleLapsed(grant, hours(2))).toBe(true);
  });

  test('an organization sets a lifetime of 5 minutes to 30 days and an idle timeout of 5 minutes to 7 days, in whole seconds', async () => {
    const { boundedSessionPolicyOf, maySetSessionPolicy } = await loadLifetimes();
    const within = [
      { lifetimeSeconds: 300, idleTimeoutSeconds: 300 },
      { lifetimeSeconds: 30 * 86_400, idleTimeoutSeconds: 7 * 86_400 },
    ];
    for (const policy of within) expect(boundedSessionPolicyOf(policy)).toEqual({ value: policy });
    const outside = [
      { lifetimeSeconds: 299, idleTimeoutSeconds: 300 },
      { lifetimeSeconds: 30 * 86_400 + 1, idleTimeoutSeconds: 300 },
      { lifetimeSeconds: 300, idleTimeoutSeconds: 299 },
      { lifetimeSeconds: 300, idleTimeoutSeconds: 7 * 86_400 + 1 },
      { lifetimeSeconds: 300.5, idleTimeoutSeconds: 300 },
    ];
    for (const policy of outside) {
      expect(boundedSessionPolicyOf(policy).problem).toMatch(/whole number of seconds from/);
    }
    expect([maySetSessionPolicy('owner'), maySetSessionPolicy('admin')]).toEqual([true, true]);
    expect([maySetSessionPolicy('member'), maySetSessionPolicy(undefined)]).toEqual([false, false]);
  });
});

describe("[p20] the event feed's retention", () => {
  test('keeps an event 24 hours: the daily job prunes those from before a day ago', async () => {
    const { feedPruneBeforeOf, feedRetentionSeconds } = await loadLifetimes();
    expect(feedRetentionSeconds).toBe(86_400);
    expect(feedPruneBeforeOf(days(1))).toEqual(from);
  });
});
