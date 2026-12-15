import { describe, expect, test } from 'bun:test';

const response = { id: 'credential-1', response: { clientDataJSON: 'e30' } };

describe('[p20] the request to add a passkey', () => {
  test("keeps the authenticator's answer, its name and createSession, and drops all else", async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { readPasskeyRegistrationRequest } = await import('./index');
    const given = { response, name: 'laptop', createSession: true };
    expect(readPasskeyRegistrationRequest({ ...given, userId: 'someone-else' })).toEqual({
      value: given,
    });
  });

  test.each([
    ['response', 'credential-1'],
    ['name', 7],
    ['createSession', 'yes'],
  ])('is refused naming %s', async (name, value) => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { readPasskeyRegistrationRequest } = await import('./index');
    const { problem = '' } = readPasskeyRegistrationRequest({ response, [name]: value });
    expect(problem).toStartWith(`${name} must be`);
  });
});
