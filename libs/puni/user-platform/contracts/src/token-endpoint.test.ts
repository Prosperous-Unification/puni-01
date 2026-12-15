import { describe, expect, test } from 'bun:test';

describe('[p20] the request to the token endpoint', () => {
  test("keeps the parameters of auth's grants and drops the client's credentials", async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { readTokenRequest } = await import('./index');
    const given = {
      grant_type: 'authorization_code',
      code: 'code-1',
      code_verifier: 'verifier-1',
      redirect_uri: 'https://client.example.test/callback',
    };
    expect(readTokenRequest({ ...given, client_secret: 'hunter2' })).toEqual({ value: given });
    // RFC 6749 6: a refresh may ask for less than its grant, never more, so the scope is read.
    expect(readTokenRequest({ ...given, scope: 'openid' })).toEqual({
      value: { ...given, scope: 'openid' },
    });
  });

  test.each([{}, { grant_type: '' }, { grant_type: 'refresh_token', refresh_token: 7 }])(
    'is refused naming what is wrong: %p',
    async (given) => {
      // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
      const { readTokenRequest } = await import('./index');
      expect(readTokenRequest(given).problem).toMatch(/grant_type|refresh_token/u);
    },
  );
});
