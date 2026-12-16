import { describe, expect, test } from 'bun:test';

describe('[p20] the requests that prove an address', () => {
  test('keep the token and the password, and drop all else', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { readEmailVerificationRequest, readPasswordResetRequest } = await import('./index');
    expect(readEmailVerificationRequest({ token: 't', email: 'eve@evil.example' })).toEqual({
      value: { token: 't' },
    });
    expect(readEmailVerificationRequest({ token: 't', password: 'p' })).toEqual({
      value: { token: 't', password: 'p' },
    });
    const reset = { token: 't', newPassword: 'p' };
    expect(readPasswordResetRequest({ ...reset, email: 'eve@evil.example' })).toEqual({
      value: reset,
    });
  });

  test.each([
    ['token', ''],
    ['password', 7],
  ])('a verification is refused naming %s', async (name, value) => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { readEmailVerificationRequest } = await import('./index');
    const { problem = '' } = readEmailVerificationRequest({ token: 't', [name]: value });
    expect(problem).toStartWith(`${name} must be`);
  });

  test('a reset is refused without the password it sets', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { readPasswordResetRequest } = await import('./index');
    const { problem = '' } = readPasswordResetRequest({ token: 't' });
    expect(problem).toStartWith('newPassword must be');
  });
});

// Hosted qualification range fixture.
