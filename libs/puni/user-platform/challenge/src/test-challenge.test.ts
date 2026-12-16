import { describe, expect, test } from 'bun:test';

const token = crypto.randomUUID();

describe('[p10] the test challenge', () => {
  test('passes its own token, from any address', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { createTestChallengeVerifier } = await import('./test-challenge');
    const verifier = createTestChallengeVerifier({ token });
    expect(await verifier.verify(token, '192.0.2.1')).toEqual({ outcome: 'passed' });
    expect(await verifier.verify(token, '2001:db8::1')).toEqual({ outcome: 'passed' });
  });

  test.each([
    ['none', ''],
    ['another', crypto.randomUUID()],
    ['its own with more after it', `${token}x`],
    ['the start of its own', token.slice(0, -1)],
  ])('refuses %s by name', async (_name, given) => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { createTestChallengeVerifier } = await import('./test-challenge');
    expect(await createTestChallengeVerifier({ token }).verify(given, '192.0.2.1')).toEqual({
      outcome: 'refused',
      reason: 'the challenge token is not the one this host passes',
    });
  });
});

// Hosted qualification range fixture.
