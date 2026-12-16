import { describe, expect, test } from 'bun:test';
import { rejects } from 'node:assert/strict';
import { corj } from '@puni-monorepo/shared-failures';
import { DiBag } from 'di-bag';
import type { PuniServiceCallSecrets, PuniSecretLease, PuniSecretProvider } from './contract';
import type { PuniServiceCallEnv } from './env';
import { PuniSecretNotDeclared, PuniSecretProviderUnknown } from './failures';
import { createCallSecrets } from './call-secrets.resource';
import { serviceModule } from './module';
import { callService, envOutsideCall, type PuniService, type PuniServiceHost } from './service';
import { PuniSecretLeasesUnreleased } from './failures';

const env: PuniServiceCallEnv = {
  host: { id: 'laptop', platform: 'linux', labels: {} },
  workspace: { root: '/work' },
  actor: { kind: 'person', id: 'owner' },
  secrets: {
    github: { provider: 'env', path: 'GITHUB_TOKEN' },
    database: { provider: 'vault', path: 'db/creds', field: 'password' },
    elsewhere: { provider: 'keychain', path: 'puni' },
  },
};

/** A host whose `read` service reads the secret named by its input through the call's secrets. */
function buildHost(providers: readonly PuniSecretProvider[]) {
  const graph = DiBag.createBuilder()
    .withInstalledModules([serviceModule])
    .withServices({
      serviceEnv: DiBag.providerWithLifetime({
        provider: envOutsideCall,
        lifetime: 'scoped:one-per-container',
      }),
      secretProviders: DiBag.providerWithLifetime({
        provider: () => providers,
        lifetime: 'singleton:one-per-container-tree',
      }),
    })
    .withServices({
      read: ({
        serviceSecrets,
      }: {
        serviceSecrets: PuniServiceCallSecrets;
      }): PuniService<string, string> => ({
        name: 'test read',
        run: async ({ input }) => ({ output: await serviceSecrets.get(input) }),
      }),
    })
    .buildContainer();
  const host: PuniServiceHost<{ read: PuniService<string, string> }> = {
    openCall: (callEnv) =>
      graph.createChildContainer(['serviceEnv'], { serviceEnv: () => callEnv }),
    clock: { now: () => new Date('2026-11-28T10:00:00.000Z') },
    puniVersion: '0.1.0',
  };
  return (name: string) => callService(host, (call) => call.resolve('read'), { input: name, env });
}

const fromEnvironment: PuniSecretProvider = {
  name: 'env',
  resolve: (ref) => Promise.resolve({ value: `value of ${ref.path}` }),
};

describe('[p10] [smoke] the secrets of a call', () => {
  test('resolve a declared secret through the provider its reference names', async () => {
    const read = buildHost([fromEnvironment]);

    expect((await read('github')).output).toBe('value of GITHUB_TOKEN');
  });

  test('never put a value in the meta or the env of the call', async () => {
    const read = buildHost([fromEnvironment]);

    const { output, meta } = await read('github');

    expect(JSON.stringify({ meta, env })).not.toContain(output);
  });

  test('refuse a name the env does not declare, naming it', async () => {
    const read = buildHost([fromEnvironment]);

    await rejects(
      read('npm'),
      (caught) => caught instanceof PuniSecretNotDeclared && /secret npm/u.test(caught.message),
    );
  });

  test('refuse a provider the host does not install, naming it and those installed', async () => {
    const read = buildHost([fromEnvironment]);

    await rejects(
      read('elsewhere'),
      (caught) =>
        caught instanceof PuniSecretProviderUnknown &&
        /provider keychain/u.test(caught.message) &&
        /installed: env/u.test(caught.message),
    );
  });

  test("propagate a provider's own failure", async () => {
    const failure = new Error('sealed');
    const read = buildHost([{ name: 'env', resolve: () => Promise.reject(failure) }]);

    await rejects(read('github'), (caught) => caught === failure);
  });

  test('release every lease when the call ends, through the provider that issued it', async () => {
    const released: PuniSecretLease[] = [];
    const lease = { id: 'lease-1', expiresAt: '2026-11-28T11:00:00.000Z' };
    const read = buildHost([
      fromEnvironment,
      {
        name: 'vault',
        resolve: () => Promise.resolve({ value: 'hunter2', lease }),
        release: (held) => {
          released.push(held);
          return Promise.resolve();
        },
      },
    ]);

    const { output } = await read('database');

    expect(output).toBe('hunter2');
    expect(released).toEqual([lease]);
  });
});

describe('[p20] releasing the leases of a call', () => {
  test('tries every lease, keeps those that failed for the next release, and throws every failure', async () => {
    const released: string[] = [];
    let refuse = true;
    const provider = (name: string): PuniSecretProvider => ({
      name,
      resolve: (ref) =>
        Promise.resolve({ value: ref.path, lease: { id: `${name}:${ref.path}`, expiresAt: '' } }),
      release: (lease) => {
        if (name === 'sync' && refuse) throw new Error('sync refused');
        if (name === 'async' && refuse) return Promise.reject(new Error('async refused'));
        released.push(lease.id);
        return Promise.resolve();
      },
    });
    const secrets = createCallSecrets({
      serviceEnv: {
        ...env,
        secrets: {
          a: { provider: 'sync', path: 'a' },
          b: { provider: 'async', path: 'b' },
          c: { provider: 'fine', path: 'c' },
        },
      },
      secretProviders: [provider('sync'), provider('async'), provider('fine')],
    });
    for (const name of ['a', 'b', 'c']) await secrets.get(name);

    await rejects(
      secrets.release(),
      (caught: unknown) =>
        caught instanceof PuniSecretLeasesUnreleased &&
        caught.cause instanceof AggregateError &&
        caught.cause.errors.length === 2 &&
        /2 of 3 secret leases were not released/u.test(caught.message),
    );
    expect(released).toEqual(['fine:c']);
    refuse = false;
    await secrets.release();

    expect(released.sort()).toEqual(['async:b', 'fine:c', 'sync:a']);
  });

  test('one lease that fails to release is a list of one cause, as several are', async () => {
    const failure = new Error('sync refused');
    const secrets = createCallSecrets({
      serviceEnv: { ...env, secrets: { a: { provider: 'sync', path: 'a' } } },
      secretProviders: [
        {
          name: 'sync',
          resolve: (ref) => Promise.resolve({ value: ref.path, lease: { id: 'a', expiresAt: '' } }),
          release: () => Promise.reject(failure),
        },
      ],
    });
    await secrets.get('a');

    await rejects(
      secrets.release(),
      (caught: unknown) =>
        caught instanceof PuniSecretLeasesUnreleased &&
        caught.cause instanceof AggregateError &&
        caught.cause.errors.length === 1 &&
        caught.cause.errors[0] === failure,
    );
  });

  test('a call that answered keeps its answer when its leases then fail to release', async () => {
    const read = buildHost([
      fromEnvironment,
      {
        name: 'vault',
        resolve: () => Promise.resolve({ value: 'hunter2', lease: { id: 'l', expiresAt: '' } }),
        release: () => Promise.reject(new Error('vault sealed')),
      },
    ]);

    const { output, meta } = await read('database');

    expect(output).toBe('hunter2');
    expect(meta.warnings?.[0]).toStartWith("the call's container did not close: ");
  });
});

describe('[p10] [smoke] reporting a lease that failed to release', () => {
  test('a release failure reaches the report as a child, its credential redacted', async () => {
    const token = `${['gh', 'p_'].join('')}${'a1B2'.repeat(9)}`;
    const secrets = createCallSecrets({
      serviceEnv: { ...env, secrets: { a: { provider: 'sync', path: 'a' } } },
      secretProviders: [
        {
          name: 'sync',
          resolve: (ref) => Promise.resolve({ value: ref.path, lease: { id: 'a', expiresAt: '' } }),
          release: () => Promise.reject(new Error(`revoking ${token} refused`)),
        },
      ],
    });
    await secrets.get('a');

    const report = corj.makeReport(
      await secrets.release().then(
        () => undefined,
        (caught: unknown) => caught,
      ),
    );
    const child = report.children?.find(({ path }) => path === '$.cause.errors[0]');
    expect(child?.stack?.[0]).toBe('Error: revoking [redacted] refused');
    expect(JSON.stringify(report)).not.toContain(token);
  });
});

// Hosted qualification range fixture.
