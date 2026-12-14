import { describe, expect, test } from 'bun:test';

const given = {
  discoveryUrl: 'https://idp.example.test/.well-known/openid-configuration',
  clientId: 'client-1',
  clientSecret: 'hunter2',
  domain: 'People.Example',
};

describe('[p20] the request to register an OIDC connection', () => {
  test('keeps its four values, the domain in lower case, and drops all else', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { readOidcConnectionRequest } = await import('./index');
    const more = { overrideUserInfo: true, organizationId: 'other', domainVerified: true };
    expect(readOidcConnectionRequest({ ...given, ...more })).toEqual({
      value: { ...given, domain: 'people.example' },
    });
  });

  test.each([
    ['discoveryUrl', 'no address'],
    ['clientId', ''],
    ['clientSecret', 7],
    ['domain', 'people example'],
    ['domain', 'example'],
  ])('is refused naming %s, without a value it was given', async (name, value) => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { readOidcConnectionRequest } = await import('./index');
    const { problem = '' } = readOidcConnectionRequest({ ...given, [name]: value });
    expect(problem).toStartWith(`${name} must be`);
    expect(problem).not.toContain('hunter2');
  });
});
