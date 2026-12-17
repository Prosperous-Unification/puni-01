import { afterAll, expect, onTestFinished, test } from 'bun:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkoutModule } from '@puni-monorepo/shared-checkout';
import { nodeHostModule, testEnv } from '@puni-monorepo/shared-testing';
import {
  leaseServerOf,
  leaseTiming,
  localTarget,
  readTargetState,
  serviceTargetOf,
  readServiceTargets,
  renewLease,
  takeLease,
  type PuniServicesNamespace,
} from '@puni-monorepo/shared-test-services';
import type { PuniAttachedSessions } from '@puni-monorepo/shared-ports';
import { DiBag } from 'di-bag';
import { dashOpsModule } from './module';

const checkoutRoot = new URL('../../../../../', import.meta.url).pathname;

/** Above what `bun test` gives a case: image pulls, Keycloak's start, and down after it. */
const realContainersMs = 600_000;

const host = DiBag.createBuilder().withInstalledModules([nodeHostModule]).buildContainer();
const processRunner = host.resolve('processRunner');
const files = host.resolve('fileSystem');
afterAll(() => host.close());

/** The services commands start no attached session: any use of one is a failure of this test. */
const noAttachedSessions = (): PuniAttachedSessions => {
  const unused = (): never => {
    throw new Error('dash ops services used an attached session');
  };
  return {
    startAttached: unused,
    guardSignals: unused,
    which: unused,
    temporaryBase: unused,
    makePrivateDirectory: unused,
    writePrivateFile: unused,
    removePrivateFile: unused,
    removeDirectory: unused,
    writeStdout: unused,
    writeStderr: unused,
  };
};

async function docker(...args: readonly string[]): Promise<string> {
  const answer = await processRunner.runAwaited(['docker', ...args], { cwd: '/' });
  assert.equal(answer.kind, 'exited', `docker ${args.join(' ')} did not start`);
  assert.equal(answer.exitCode, 0, `docker ${args.join(' ')}: ${answer.stderr}`);
  return answer.stdout.trim();
}

/** The containers, each as its id and name, that carry `label`, or whose name starts with `prefix`. */
const containersLabelled = async (label: string) =>
  (await docker('ps', '--all', '--filter', `label=${label}`, '--format', '{{.ID}} {{.Names}}'))
    .split('\n')
    .filter((line) => line !== '');
const containersNamed = async (prefix: string) =>
  (await docker('ps', '--all', '--filter', `name=^${prefix}`, '--format', '{{.ID}} {{.Names}}'))
    .split('\n')
    .filter((line) => line !== '');

/**
 * A namespace of this test's own under a scratch state directory: its containers are named and
 * labelled apart from the owner's and any enclosing build's puni-services-local-*, and removed
 * once this process is gone, however it ended.
 */
function isolatedNamespace(): PuniServicesNamespace {
  const id = crypto.randomUUID();
  const stateDirectory = mkdtempSync(join(tmpdir(), 'puni-itest-services-'));
  const namespace = {
    prefix: `puni-itest-${id}`,
    label: `puni.services=puni-itest-${id}`,
    stateDirectory,
  };
  const script =
    'cat > /dev/null; docker ps --all --quiet --filter "label=$0" | xargs -r docker rm --force --volumes';
  Bun.spawn(['sh', '-c', script, namespace.label], {
    stdin: 'pipe',
    stdout: 'ignore',
    stderr: 'ignore',
    detached: true,
  }).unref();
  onTestFinished(async () => {
    const left = await containersLabelled(namespace.label);
    if (left.length > 0)
      await docker('rm', '--force', '--volumes', ...left.map((line) => line.split(' ')[0] ?? ''));
    rmSync(stateDirectory, { recursive: true, force: true });
  });
  return namespace;
}

/** dashOpsModule on this machine, in `namespace`. */
function composeServices(namespace: PuniServicesNamespace) {
  const container = DiBag.createBuilder()
    .withInstalledModules([nodeHostModule])
    .withInstalledModules([checkoutModule, dashOpsModule])
    .withServices({
      workflowCatalog: () => ({ list: () => Promise.resolve([]) }),
      attachedSessions: noAttachedSessions,
      testServicesNamespace: () => namespace,
    })
    .buildContainer();
  onTestFinished(() => container.close());
  const services = container.resolve('dashOpsServices');
  const env = testEnv(checkoutRoot);
  return {
    up: async (names: readonly ('postgres' | 'keycloak')[]) =>
      (
        await services['dash ops services up'].run({
          input: { services: names, target: localTarget },
          env,
        })
      ).output,
    down: async (names: readonly ('postgres' | 'keycloak')[]) =>
      (
        await services['dash ops services down'].run({
          input: { services: names, target: localTarget, force: false },
          env,
        })
      ).output,
  };
}

test(
  '[p10] up then down in an isolated namespace',
  async () => {
    const ownersBefore = await containersNamed('puni-services-local-');
    const namespace = isolatedNamespace();
    const services = composeServices(namespace);

    const up = await services.up([]);
    expect(up.services.map(({ service, action }) => [service, action])).toEqual([
      ['postgres', 'started'],
      ['keycloak', 'started'],
    ]);
    const state = readTargetState(files, namespace, localTarget);
    assert.ok(state, 'up wrote the state of the target local');
    const { postgres, keycloak } = state.services;
    assert.ok(postgres && keycloak, 'the state holds both services');

    // Keycloak answers its master realm, and grants the generated admin a token.
    const realm = await fetch(`http://127.0.0.1:${String(keycloak.port)}/realms/master`);
    expect(realm.status).toBe(200);
    const token = await fetch(
      `http://127.0.0.1:${String(keycloak.port)}/realms/master/protocol/openid-connect/token`,
      {
        method: 'POST',
        body: new URLSearchParams({
          grant_type: 'password',
          client_id: 'admin-cli',
          username: 'admin',
          password: state.credentials.keycloakAdminPassword,
        }),
      },
    );
    expect(token.status).toBe(200);

    // Postgres accepts the generated password over TCP, and refuses a wrong one.
    const connect = async (password: string) => {
      const url = `postgres://postgres:${password}@127.0.0.1:${String(postgres.port)}/postgres`;
      const sql = new Bun.SQL({ url, max: 1, connectionTimeout: 5 });
      try {
        const rows: unknown = await sql`SELECT 1 AS one`;
        return rows;
      } finally {
        await sql.close();
      }
    };
    expect(await connect(state.credentials.postgresPassword)).toEqual([{ one: 1 }]);
    await assert.rejects(connect('not-the-generated-password'));

    // A second up finds both healthy on their pins and starts nothing.
    const again = await services.up([]);
    expect(again.services.map(({ action }) => action)).toEqual(['reused', 'reused']);
    expect(await containersLabelled(namespace.label)).toHaveLength(2);

    const down = await services.down([]);
    expect(down.isStateRemoved).toBe(true);
    expect(await containersLabelled(namespace.label)).toEqual([]);
    expect(existsSync(join(namespace.stateDirectory, 'test-services-local.json'))).toBe(false);
    expect(await containersNamed('puni-services-local-')).toEqual(ownersBefore);
  },
  realContainersMs,
);

test(
  '[p20] a lease taken, or an expired one renewed, during down postgres waits and fails, never handed a removed database',
  async () => {
    const namespace = isolatedNamespace();
    expect((await composeServices(namespace).up(['postgres'])).services).toHaveLength(1);
    const state = readTargetState(files, namespace, localTarget);
    assert.ok(state, 'up wrote the state of the target local');
    const target = serviceTargetOf(
      await readServiceTargets({ read: () => Promise.resolve(undefined) }),
      localTarget,
    );
    const server = leaseServerOf(namespace, target, state);
    assert.ok(server, 'the state names a Postgres server');
    // A lease whose expiry has passed, so down counts it as not live and goes on without --force.
    const expired = await takeLease(
      {
        processRunner,
        clock: { now: () => new Date(Date.now() - leaseTiming.expiryMs - 60_000) },
        ids: { unique: () => crypto.randomUUID() },
      },
      server,
      'a consumer whose lease expired',
    );

    // down's removal of Postgres waits here, after its lease check, holding the lease lock: a
    // docker first on PATH holds `rm` of its container until the test lets it go on.
    const pause = mkdtempSync(join(tmpdir(), 'puni-itest-pause-'));
    const realDocker = Bun.which('docker');
    assert.ok(realDocker, 'docker is on PATH');
    writeFileSync(
      join(pause, 'docker'),
      [
        '#!/bin/sh',
        `if [ "$1" = rm ] && printf '%s\\n' "$@" | grep -qx ${JSON.stringify(server.container)}; then`,
        `  touch ${JSON.stringify(join(pause, 'removing'))}`,
        // A test that fails first removes the pause directory, which lets the removal go on too.
        `  while [ -d ${JSON.stringify(pause)} ] && [ ! -e ${JSON.stringify(join(pause, 'resume'))} ]; do sleep 0.1; done`,
        'fi',
        `exec ${JSON.stringify(realDocker)} "$@"`,
        '',
      ].join('\n'),
    );
    chmodSync(join(pause, 'docker'), 0o755);
    const path = process.env['PATH'];
    process.env['PATH'] = `${pause}:${path ?? ''}`;
    onTestFinished(() => {
      process.env['PATH'] = path;
      rmSync(pause, { recursive: true, force: true });
    });
    const down = composeServices(namespace).down(['postgres']);
    while (!existsSync(join(pause, 'removing'))) await Bun.sleep(100);

    let settled = false;
    const renew = renewLease(
      { processRunner, clock: { now: () => new Date() } },
      server,
      expired,
    ).then(
      (lease) => lease,
      (caught: unknown) => caught,
    );
    let renewSettled = false;
    void renew.finally(() => {
      renewSettled = true;
    });
    const take = takeLease(
      {
        processRunner,
        clock: { now: () => new Date() },
        ids: { unique: () => crypto.randomUUID() },
      },
      server,
      'a consumer that asks during down',
    ).then(
      (lease) => lease,
      (caught: unknown) => caught,
    );
    void take.finally(() => {
      settled = true;
    });
    await Bun.sleep(3_000);
    expect([settled, renewSettled]).toEqual([false, false]);

    writeFileSync(join(pause, 'resume'), '');
    expect((await down).removed).toEqual([server.container]);
    const failed = await take;
    assert.ok(failed instanceof Error, 'the lease take failed');
    expect(failed.message).toContain('Postgres of the service target local is down');
    const unrenewed = await renew;
    assert.ok(unrenewed instanceof Error, 'the renewal of the expired lease failed');
    expect(unrenewed.message).toContain('Postgres of the service target local is down');
    expect(await containersLabelled(namespace.label)).toEqual([]);
  },
  realContainersMs,
);
