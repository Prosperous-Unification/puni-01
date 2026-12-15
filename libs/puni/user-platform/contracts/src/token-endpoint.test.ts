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

describe('[p20] the request of a token exchange', () => {
  const exchange = {
    grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange',
    subject_token: 'token-1',
    subject_token_type: 'urn:ietf:params:oauth:token-type:access_token',
    subject_token_proof: 'proof-1',
    new_agent_name: 'Child',
    targets: 'org:a/mcp:notes',
  };

  test('names its subject, the proof by its key and the child it asks for', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { readTokenExchange, readTokenRequest } = await import('./index');
    const request = readTokenRequest(exchange).value;
    expect(request && readTokenExchange(request)).toEqual<unknown>({
      value: {
        subjectToken: 'token-1',
        subjectTokenProof: 'proof-1',
        agent: undefined,
        newAgentName: 'Child',
        targets: ['org:a/mcp:notes'],
        lifetimeSeconds: 86_400,
      },
    });
  });

  test.each([
    [{ subject_token: undefined }, /subject_token is required/u],
    [{ subject_token_type: 'urn:ietf:params:oauth:token-type:id_token' }, /subject_token_type/u],
    [{ subject_token_proof: undefined }, /subject_token_proof/u],
    [{ new_agent_name: undefined }, /agent/u],
  ])('is refused naming what it lacks: %p', async (changes, named) => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { readTokenExchange, readTokenRequest } = await import('./index');
    const request = readTokenRequest({ ...exchange, ...changes }).value;
    expect(request && readTokenExchange(request).problem).toMatch(named);
  });
});
