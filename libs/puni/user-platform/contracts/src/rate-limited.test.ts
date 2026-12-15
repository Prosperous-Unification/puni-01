import { describe, expect, test } from 'bun:test';

describe('[p10] the body of a limited answer', () => {
  test('is a named error, and round-trips through JSON', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { rateLimited, readNamedErrorBody, readRateLimitedBody } = await import('./index');
    const sent = JSON.parse(JSON.stringify(rateLimited)) as unknown;
    expect(readRateLimitedBody(sent)).toEqual({ value: rateLimited });
    expect(readNamedErrorBody(sent)).toEqual({ value: rateLimited });
  });

  test('refuses another named error, saying what is wrong', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { readRateLimitedBody } = await import('./index');
    const { value, problem } = readRateLimitedBody({
      error: 'invalid_grant',
      error_description: 'The grant has ended.',
    });
    expect(value).toBeUndefined();
    expect(problem).toContain('error must be');
  });
});
