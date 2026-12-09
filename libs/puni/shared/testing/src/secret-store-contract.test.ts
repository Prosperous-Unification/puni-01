import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { rejects } from 'node:assert/strict';
import { createEnvSecretProvider, createHostSecretProviders } from '@puni-monorepo/shared-adapters';
import type { PuniSecretProvider } from '@puni-monorepo/shared-ports';

/** A variable set for each test and removed after it. */
const held = 'PUNI_TEST_CONTRACT_SECRET';
const heldValue = 'fixture value';
/** A variable set empty, which holds no secret. */
const empty = 'PUNI_TEST_CONTRACT_EMPTY';
/** A variable never set. */
const unset = 'PUNI_TEST_CONTRACT_UNSET';

beforeEach(() => {
  process.env[held] = heldValue;
  process.env[empty] = '';
});
afterEach(() => {
  delete process.env['PUNI_TEST_CONTRACT_SECRET'];
  delete process.env['PUNI_TEST_CONTRACT_EMPTY'];
});

/** The one provider this host installs, reading the process's environment. */
function openHostProvider(): PuniSecretProvider {
  const [provider, ...others] = createHostSecretProviders();
  expect(others).toEqual([]);
  if (provider === undefined) throw new Error('the host installs no secret provider');
  return provider;
}

/** The provider tests give in its place, over an environment of their own. */
function openGivenProvider(): PuniSecretProvider {
  return createEnvSecretProvider({ [held]: heldValue, [empty]: '' });
}

/**
 * The host installs only the `env` provider, so the contract compares it over the process's
 * environment with the same provider over an environment a test gives.
 */
describe.each([
  ['the host adapter', openHostProvider],
  ['the given environment', openGivenProvider],
] as const)('[p10] the secret store contract: %s', (_name, open) => {
  test('a secret set is resolved by its path, with no lease to release', async () => {
    const provider = open();

    expect(provider.name).toBe('env');
    expect(await provider.resolve({ provider: 'env', path: held })).toEqual({ value: heldValue });
  });

  test('a secret unset or empty is refused, naming its path', async () => {
    const provider = open();

    for (const path of [unset, empty]) {
      await rejects(provider.resolve({ provider: 'env', path }), (caught: unknown) => {
        expect(caught).toBeInstanceOf(Error);
        expect((caught as Error).message).toContain(path);
        return true;
      });
    }
  });

  test('a field or a version, which an environment variable has none of, is refused', async () => {
    const provider = open();

    for (const ref of [
      { provider: 'env', path: held, field: 'token' },
      { provider: 'env', path: held, version: 2 },
    ]) {
      await rejects(provider.resolve(ref), (caught: unknown) => {
        expect((caught as Error).message).toContain(held);
        return true;
      });
    }
  });
});
