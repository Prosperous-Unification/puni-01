import { afterAll, expect, test } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { nodeHostModule } from '@puni-monorepo/shared-testing';
import { servicesNamespaceIn } from '@puni-monorepo/shared-test-services';
import type { PuniAttachedSessions } from '@puni-monorepo/shared-ports';
import { DiBag } from 'di-bag';
import { createFastClock } from './host-memory.test-host';
import type { PuniFixtureWorld } from './services-docker.test-host';
import { createTestServices } from './test-services.resource';

const checkoutRoot = new URL('../../../../../', import.meta.url).pathname;
const stubDocker = new URL('./services-docker.test-host.ts', import.meta.url).pathname;
const kiBPerGiB = 1024 * 1024;

const host = DiBag.createBuilder().withInstalledModules([nodeHostModule]).buildContainer();
afterAll(() => host.close());

/** up runs no command in this terminal: any use of an attached session is a failure of this test. */
function noAttachedSessions(): PuniAttachedSessions {
  const unused = (): never => {
    throw new Error('up used an attached session');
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
}

/** The services resource on the stub docker, in a scratch namespace, with `freeKiB` free. */
function servicesWithFree(freeKiB: number) {
  const root = mkdtempSync(join(tmpdir(), 'puni-services-memory-'));
  const world = join(root, 'world.json');
  const log = join(root, 'docker.log');
  const empty: PuniFixtureWorld = {
    ports: { postgres: 15_432, keycloak: 18_080 },
    containers: {},
    leases: [],
  };
  writeFileSync(world, JSON.stringify(empty));
  writeFileSync(log, '');
  const bun = host.resolve('processRunner');
  const resource = createTestServices({
    processRunner: {
      ...bun,
      runAwaited: (argv, options) =>
        bun.runAwaited([process.execPath, stubDocker, ...argv.slice(1)], {
          ...options,
          env: { ...options.env, PUNI_STUB_DOCKER_WORLD: world, PUNI_STUB_DOCKER_LOG: log },
        }),
    },
    fileSystem: host.resolve('fileSystem'),
    ...createFastClock(),
    ids: { unique: () => crypto.randomUUID() },
    hostConfiguration: { read: () => Promise.resolve(undefined) },
    checkoutRegistry: {
      locate: () => ({ root: checkoutRoot, type: 'system-state' }) as never,
      resolve: () => {
        throw new Error('the services resource resolves no other repository');
      },
    },
    testServiceHost: {
      releaseWithThisProcess: () => undefined,
      ask: () => Promise.resolve({ kind: 'answered' }),
      digest: (text) => text,
    },
    testServicesNamespace: servicesNamespaceIn(join(root, 'state')),
    hostMemory: {
      lockPath: () => join(root, 'host-memory.lock'),
      availableKiB: () => freeKiB,
      runHoldingLock: async (work) => work(),
    },
    attachedSessions: noAttachedSessions(),
    ambientEnvironment: { variables: () => ({}) },
  });
  const dockerRuns = () =>
    readFileSync(log, 'utf8')
      .split('\n')
      .filter((line) => line !== '')
      .map((line) => JSON.parse(line) as string[])
      .filter(([command]) => command === 'run');
  const remove = (): void => {
    rmSync(root, { recursive: true, force: true });
  };
  return { resource, dockerRuns, remove };
}

test('[p20] up refuses when free memory is below the need of what it would start, naming both', async () => {
  const { resource, dockerRuns, remove } = servicesWithFree(kiBPerGiB);
  try {
    await assert.rejects(
      resource.up(checkoutRoot, { services: [] }),
      (error: unknown) =>
        error instanceof Error &&
        error.message.includes(
          'starting postgres and keycloak needs 1.35 GiB of memory and this host has 1.00 GiB free',
        ),
    );
    expect(dockerRuns()).toEqual([]);
    expect(await resource.up(checkoutRoot, { services: ['postgres'] })).toMatchObject({
      services: [{ service: 'postgres', action: 'started' }],
    });
  } finally {
    remove();
  }
}, 90_000);
