import { describe, expect, test } from 'bun:test';
import { rejects } from 'node:assert/strict';
import { randomBytes } from 'node:crypto';

const path = 'auth/column-key';
const variableOf = (version: number) => `PUNI_SECRET_AUTH__COLUMN_KEY__V${String(version)}`;
const leaseSeconds = 60;

/** A store over an environment and a clock that the test changes, and the envelopes over both. */
async function openSecrets(environment: Record<string, string | undefined>) {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const stores = await import('./environment-secret-store.repository');
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { createSecretEnvelopes } = await import('./envelopes.repository');
  let now = new Date('2030-01-01T00:00:00Z');
  let fetches = 0;
  const clock = { now: () => now };
  const secretSettings = { columnKeyPath: path, leaseSeconds, environment };
  const secretStore = stores.createEnvironmentSecretStore({ secretSettings, clock });
  const counted = {
    get: (reference: Parameters<typeof secretStore.get>[0]) => {
      fetches += 1;
      return secretStore.get(reference);
    },
  };
  return {
    secretStore,
    envelopes: createSecretEnvelopes({ secretStore: counted, clock, secretSettings }),
    countFetches: () => fetches,
    passSeconds: (seconds: number) => {
      now = new Date(now.getTime() + seconds * 1000);
    },
    secondsFromNow: (seconds: number) => new Date(now.getTime() + seconds * 1000),
  };
}

const makeKey = () => randomBytes(32).toString('base64');
const keyVersionOf = (envelope: string) =>
  (JSON.parse(envelope) as { keyVersion: number }).keyVersion;

describe('[p10] the SecretStore over the environment', () => {
  test('answers a path with its newest version, or the one asked for, under a lease', async () => {
    const { secretStore, secondsFromNow } = await openSecrets({
      [variableOf(2)]: 'second',
      [variableOf(10)]: 'tenth',
      [`${variableOf(2)}B`]: 'of no version',
      PUNI_SECRET_AUTH__COLUMN_KEY__OLD__V11: 'of another path',
    });
    const lease = { expiresAt: secondsFromNow(leaseSeconds) };
    expect(await secretStore.get({ path })).toMatchObject({ value: 'tenth', version: 10, lease });
    expect(await secretStore.get({ path, version: 2 })).toMatchObject({
      value: 'second',
      version: 2,
      lease,
    });
  });

  test.each(['', undefined])(
    'a newer version set to %p is none, and the older answers',
    async (newer) => {
      const { secretStore } = await openSecrets({
        [variableOf(1)]: 'first',
        [variableOf(2)]: newer,
      });
      expect(await secretStore.get({ path })).toMatchObject({ value: 'first', version: 1 });
    },
  );

  test.each([
    ['nothing is set', {}, undefined, 1],
    ['the variable is empty', { [variableOf(1)]: '' }, undefined, 1],
    ['another version is set', { [variableOf(1)]: 'first' }, 2, 2],
  ])('a path at which %s is an error naming it', async (_name, environment, version, missing) => {
    const { secretStore } = await openSecrets(environment);
    await rejects(
      secretStore.get({ path, version }),
      ({ message }: Error) => message.includes(path) && message.includes(variableOf(missing)),
    );
  });

  test.each(['', 'Auth/key', 'auth//key', 'auth/key-', 'auth_key', '../key'])(
    'the path "%s" is refused',
    async (refused) => {
      const { secretStore } = await openSecrets({});
      await rejects(secretStore.get({ path: refused }), /secret path .* is refused/u);
    },
  );

  test('a put is refused, naming the path and the variable to set, without the value', async () => {
    const { secretStore } = await openSecrets({ [variableOf(1)]: 'first' });
    await rejects(
      secretStore.put(path, 'hunter2'),
      ({ message }: Error) =>
        message.includes(path) && message.includes(variableOf(2)) && !message.includes('hunter2'),
    );
  });

  test('a lease is renewed until it lapses or its secret is gone', async () => {
    const environment: Record<string, string | undefined> = { [variableOf(1)]: 'first' };
    const { secretStore, passSeconds, secondsFromNow } = await openSecrets(environment);
    const { lease } = await secretStore.get({ path });
    passSeconds(leaseSeconds - 1);
    const renewed = await secretStore.renew(lease);
    expect(renewed).toEqual({ id: lease.id, expiresAt: secondsFromNow(leaseSeconds) });
    passSeconds(1);
    await rejects(secretStore.renew(lease), /auth\/column-key.* lapsed/u);
    environment[variableOf(1)] = undefined;
    await rejects(secretStore.renew(renewed), /no secret at auth\/column-key/u);
    await secretStore.release(renewed);
  });
});

describe('[p10] what is encrypted by a key of the SecretStore', () => {
  test('under version 1 still reads after the rotation to version 2, which encrypts what follows', async () => {
    const environment: Record<string, string | undefined> = { [variableOf(1)]: makeKey() };
    const { envelopes, passSeconds } = await openSecrets(environment);
    const first = await envelopes.seal('before', 'account.idToken');
    environment[variableOf(2)] = makeKey();
    passSeconds(leaseSeconds);
    const second = await envelopes.seal('after', 'account.idToken');
    expect([first, second].map(keyVersionOf)).toEqual([1, 2]);

    // As a service started after the rotation reads them.
    const restarted = await openSecrets(environment);
    expect(await restarted.envelopes.open(first, 'account.idToken')).toBe('before');
    expect(await restarted.envelopes.open(second, 'account.idToken')).toBe('after');

    environment[variableOf(1)] = undefined;
    const withoutFirst = await openSecrets(environment);
    await rejects(
      withoutFirst.envelopes.open(first, 'account.idToken'),
      ({ message }: Error) => message.includes(path) && message.includes(variableOf(1)),
    );
  });

  test('has its key fetched once for a lease, and again by the first read after it lapsed', async () => {
    const environment: Record<string, string | undefined> = { [variableOf(1)]: makeKey() };
    const { envelopes, countFetches, passSeconds } = await openSecrets(environment);
    const sealed = await envelopes.seal('a token', 'account.idToken');
    const open = () => envelopes.open(sealed, 'account.idToken');
    await open();
    const fetched = countFetches();
    passSeconds(leaseSeconds - 1);
    await open();
    expect(countFetches()).toBe(fetched);
    passSeconds(1);
    expect(await open()).toBe('a token');
    expect(countFetches()).toBe(fetched + 1);

    environment[variableOf(1)] = undefined;
    expect(await open()).toBe('a token');
    passSeconds(leaseSeconds);
    await rejects(open(), /no secret at auth\/column-key/u);
  });
});
