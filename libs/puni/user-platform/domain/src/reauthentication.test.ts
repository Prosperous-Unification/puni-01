import { expect, test } from 'bun:test';

const now = new Date('2026-12-16T12:00:00Z');
const minutesAgo = (minutes: number) => new Date(now.getTime() - minutes * 60_000);

test('[p10] a re-authentication within 10 minutes counts, an older one, one in the future and none do not', async () => {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { isJustReauthenticated } = await import('./index');
  expect(isJustReauthenticated(now, now)).toBe(true);
  expect(isJustReauthenticated(minutesAgo(9.99), now)).toBe(true);
  expect(isJustReauthenticated(minutesAgo(10), now)).toBe(true);
  expect(isJustReauthenticated(minutesAgo(10.01), now)).toBe(false);
  expect(isJustReauthenticated(minutesAgo(60 * 24), now)).toBe(false);
  expect(isJustReauthenticated(minutesAgo(-0.01), now)).toBe(false);
  expect(isJustReauthenticated(undefined, now)).toBe(false);
});
