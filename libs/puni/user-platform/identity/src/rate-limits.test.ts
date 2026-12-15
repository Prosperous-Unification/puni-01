import { describe, expect, test } from 'bun:test';
import type { PuniRateCounter } from '@puni-monorepo/user-platform-ports';

const at = new Date('2026-12-15T06:00:00Z');

/** Counters in memory, one window each, with every key they were asked for. */
function openCounters() {
  const counts = new Map<string, number>();
  const keys: string[] = [];
  const rateCounter: Pick<PuniRateCounter, 'add'> = {
    add: ({ key }) => {
      keys.push(key);
      const count = (counts.get(key) ?? 0) + 1;
      counts.set(key, count);
      return Promise.resolve({ count, windowStart: at });
    },
  };
  return { rateCounter, keys, clock: { now: () => at } };
}

async function openPorts() {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { keyedEmailHashOf } = await import('./rate-limits');
  return { ...openCounters(), hashEmail: keyedEmailHashOf('a secret of thirty-two characters!') };
}

describe('[p10] the limits by route', () => {
  test('per IP, on the key better-auth gives the same request, up to the route’s limit', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { limitByIp, routeLimits } = await import('./rate-limits');
    const ports = openCounters();
    const { max, window } = routeLimits['/sign-up/email'].perIp;
    const answers = [];
    for (let sent = 0; sent <= max; sent += 1) {
      answers.push(await limitByIp(ports, { route: '/sign-up/email', ip: '192.0.2.7' }));
    }
    expect(answers.slice(0, max)).toEqual(
      Array.from({ length: max }, () => ({ outcome: 'admitted' })),
    );
    expect(answers.at(-1)).toEqual({ outcome: 'limited', retryAfterSeconds: window });
    expect(new Set(ports.keys)).toEqual(new Set(['192.0.2.7|/sign-up/email']));
  });

  test('per email, by a keyed hash of the address, alike for any case of it, apart for each route', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { limitByEmail } = await import('./rate-limits');
    const ports = await openPorts();
    await limitByEmail(ports, { route: '/sign-in/email', email: 'Ada@People.example' });
    await limitByEmail(ports, { route: '/sign-in/email', email: 'ada@people.example' });
    await limitByEmail(ports, { route: '/request-password-reset', email: 'ada@people.example' });
    const [first, second, third] = ports.keys;
    expect(first).toBe(second);
    expect(third).not.toBe(first);
    expect(first).toMatch(/^email:[\w-]{43}\|\/sign-in\/email$/u);
    expect(ports.keys.join()).not.toContain('people.example');
  });

  test('per email, one beyond the limit is limited for a known and an unknown address alike', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { limitByEmail, routeLimits } = await import('./rate-limits');
    const ports = await openPorts();
    const { max } = routeLimits['/request-password-reset'].perEmail;
    const lastOf = async (email: string) => {
      let answer;
      for (let sent = 0; sent <= max; sent += 1) {
        answer = await limitByEmail(ports, { route: '/request-password-reset', email });
      }
      return answer;
    };
    expect(await lastOf('ada@people.example')).toEqual(await lastOf('nobody@people.example'));
  });

  test('the hash depends on the secret, so another host’s keys tell nothing', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { keyedEmailHashOf } = await import('./rate-limits');
    const email = 'ada@people.example';
    const [one, other] = await Promise.all([
      keyedEmailHashOf('a secret of thirty-two characters!')(email),
      keyedEmailHashOf('another secret of thirty-two chars')(email),
    ]);
    expect(one).not.toBe(other);
  });
});

describe('[p20] the routes that have limits', () => {
  test('are found by their path, those per email apart', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { emailLimitedRouteOf, limitedRouteOf } = await import('./rate-limits');
    expect(limitedRouteOf('/verify-email')).toBe('/verify-email');
    expect(limitedRouteOf('/organizations')).toBeUndefined();
    expect(limitedRouteOf(undefined)).toBeUndefined();
    expect(limitedRouteOf('toString')).toBeUndefined();
    expect(emailLimitedRouteOf('/sign-in/email')).toBe('/sign-in/email');
    expect(emailLimitedRouteOf('/verify-email')).toBeUndefined();
  });

  test('ended counters are those whose window began before the longest window of any limit', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { removeEndedCounters } = await import('./rate-limits');
    const removed: Date[] = [];
    const rateCounter = {
      removeBefore: (before: Date) => {
        removed.push(before);
        return Promise.resolve();
      },
    };
    await removeEndedCounters({ rateCounter, clock: { now: () => at } });
    expect(removed).toEqual([new Date('2026-12-15T05:00:00Z')]);
  });
});
