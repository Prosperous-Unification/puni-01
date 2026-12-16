import { expect, test } from 'bun:test';
import type { PuniRateAnswer } from '@puni-monorepo/user-platform-domain';
import { tokenPath } from './token-endpoint';

const unused = () => Promise.reject(new Error('not asked in this test'));

test("[p20] better-auth's limiter counts auth's routes alone, the token endpoint among them, and every other route none", async () => {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { rateLimitOptionsOf } = await import('./abuse-guards');
  const options = rateLimitOptionsOf({
    trustedProxies: [],
    countRequest: unused,
    limitByEmail: unused,
    signUpChallengeRefusal: unused,
  });
  const routes = Object.keys(options.customRules);
  expect(options.enabled).toBe(true);
  expect(routes).toContain(tokenPath);
  expect(routes.at(-1)).toBe('/**');
  expect(options.customRules['/**']).toBe(false);
  expect(routes.indexOf('/sign-in/email')).toBeLessThan(routes.indexOf('/sign-in/*'));
});

test('[p20] a count beyond a limit answers better-auth with when to come again', async () => {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { rateLimitOptionsOf } = await import('./abuse-guards');
  const answerOf = (max: number): PuniRateAnswer =>
    max === 0 ? { outcome: 'admitted' } : { outcome: 'limited', retryAfterSeconds: 12 };
  const { customStorage } = rateLimitOptionsOf({
    trustedProxies: [],
    countRequest: (_key, { max }) => Promise.resolve(answerOf(max)),
    limitByEmail: unused,
    signUpChallengeRefusal: unused,
  });
  expect(await customStorage.consume('ip|/x', { window: 60, max: 0 })).toEqual({
    allowed: true,
    retryAfter: null,
  });
  expect(await customStorage.consume('ip|/x', { window: 60, max: 1 })).toEqual({
    allowed: false,
    retryAfter: 12,
  });
});

// Hosted qualification range fixture.
