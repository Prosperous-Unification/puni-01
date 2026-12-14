import { describe, expect, test } from 'bun:test';
import assert from 'node:assert/strict';
import { type } from 'arktype';

const settings = type({
  AUTH_ISSUER: 'string.url',
  AUTH_SECRET: 'string >= 32',
  AUTH_PORT: 'string.integer.parse = "3000"',
  'AUTH_PROXY_HEADER?': 'string',
});
const variables = { AUTH_ISSUER: 'https://auth.example.test', AUTH_SECRET: 's'.repeat(32) };

/** The message of the refusal of `given`; fails when it is not refused by name. */
async function readRefusal(
  declared: type.Any<object>,
  given: Readonly<Record<string, string | undefined>>,
): Promise<string> {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { PuniSettingsRefused, readUserPlatformConfig } = await import('./index');
  try {
    readUserPlatformConfig(declared, given);
  } catch (caught) {
    assert.ok(caught instanceof PuniSettingsRefused);
    return caught.message;
  }
  return assert.fail('the settings were read');
}

describe('[p20] the settings of a service', () => {
  test('are read with their defaults, without the variables it does not declare', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { readUserPlatformConfig } = await import('./index');
    expect(readUserPlatformConfig(settings, { ...variables, HOME: '/home/someone' })).toEqual({
      ...variables,
      AUTH_PORT: 3000,
    });
  });

  test.each([
    ['absent', {}],
    ['undefined', { AUTH_ISSUER: undefined }],
    ['empty', { AUTH_ISSUER: '' }],
  ])('a missing required setting, %s, is an error naming it', async (_name, issuer) => {
    const message = await readRefusal(settings, { AUTH_SECRET: variables.AUTH_SECRET, ...issuer });
    expect(message).toContain('AUTH_ISSUER is not set');
    expect(message).not.toContain('AUTH_SECRET');
  });

  test('every missing setting is named at once', async () => {
    const message = await readRefusal(settings, {});
    expect(message).toContain('AUTH_ISSUER is not set');
    expect(message).toContain('AUTH_SECRET is not set');
    expect(message).not.toContain('AUTH_PROXY_HEADER');
  });

  test('a malformed setting is named with what it must be, never with its value', async () => {
    const message = await readRefusal(settings, { ...variables, AUTH_SECRET: 'hunter2' });
    expect(message).toContain('AUTH_SECRET must be at least 32 characters');
    expect(message).not.toContain('is not set');
    expect(message).not.toContain('hunter2');
  });

  test('a setting another one requires is named when it is missing', async () => {
    const store = type({ STORE_DIALECT: "'sqlite'", STORE_FILE: 'string' }).or({
      STORE_DIALECT: "'postgres'",
      STORE_URL: 'string.url',
    });
    expect(await readRefusal(store, { STORE_DIALECT: 'postgres' })).toContain(
      'STORE_URL is not set',
    );
    expect(await readRefusal(store, {})).toContain('STORE_DIALECT is not set');
  });

  test('a missing setting is named where a default chooses which settings are required', async () => {
    const store = type({ STORE_DIALECT: "'sqlite' = 'sqlite'", STORE_FILE: 'string' }).or({
      STORE_DIALECT: "'postgres'",
      STORE_URL: 'string.url',
    });
    expect(await readRefusal(store, { STORE_DIALECT: 'postgres' })).toContain('STORE_URL must be');
  });
});
