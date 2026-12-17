import { afterAll, beforeAll, describe, expect, onTestFinished, test } from 'bun:test';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { puniExitCodes } from '@puni-monorepo/shared-command';
import { nodeHostModule } from '@puni-monorepo/shared-testing';
import {
  readPinnedService,
  servicesNamespaceIn,
  type PuniTargetState,
} from '@puni-monorepo/shared-test-services';
import { DiBag } from 'di-bag';
import type { PuniFixtureContainer, PuniFixtureWorld } from './services-docker.test-host';

const checkoutRoot = new URL('../../../../../', import.meta.url).pathname;
const entrypoint = join(checkoutRoot, 'apps/puni/cli/src/entrypoint.ts');
const stubDocker = new URL('./services-docker.test-host.ts', import.meta.url).pathname;

/** What a refusal the person can act on exits with, unlike a defect of the host. */
const refusedExit = puniExitCodes.refused.code;

// This file imports no value of the change, so on its base each case runs and fails on the CLI
// it spawns instead of the file failing to load: it reads and writes the stub's world itself.
const worldAt = (path: string): PuniFixtureWorld =>
  JSON.parse(readFileSync(path, 'utf8')) as PuniFixtureWorld;

const writeWorld = (path: string, world: PuniFixtureWorld): void => {
  writeFileSync(path, JSON.stringify(world));
};

/** Above what `bun test` gives a case: each spawns the CLI, which takes seconds to start. */
const cliCaseMs = 90_000;

const host = DiBag.createBuilder().withInstalledModules([nodeHostModule]).buildContainer();
const files = host.resolve('fileSystem');
const pins = {
  postgres: readPinnedService(files, checkoutRoot, 'postgres', 'unused').image,
  keycloak: readPinnedService(files, checkoutRoot, 'keycloak', 'unused').image,
};

/** A fake Postgres that admits any login, and a fake Keycloak that serves /realms/master. */
let fakes: { readonly postgres: number; readonly keycloak: number; stop(): void };

beforeAll(() => {
  const message = (type: string, body: readonly number[]) => {
    const bytes = new Uint8Array(5 + body.length);
    bytes[0] = type.charCodeAt(0);
    new DataView(bytes.buffer).setInt32(1, 4 + body.length);
    bytes.set(body, 5);
    return bytes;
  };
  const sslRequest = 80_877_103;
  const postgres = Bun.listen({
    hostname: '127.0.0.1',
    port: 0,
    socket: {
      // eslint-disable-next-line id-denylist -- Bun.listen names the socket's handler for bytes data
      data(socket, received) {
        if (
          received.length === 8 &&
          new DataView(received.buffer, received.byteOffset).getInt32(4) === sslRequest
        ) {
          socket.write('N');
          return;
        }
        // AuthenticationOk, then ReadyForQuery: a connection made.
        socket.write(new Uint8Array([...message('R', [0, 0, 0, 0]), ...message('Z', [73])]));
      },
    },
  });
  const keycloak = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: (request) =>
      new Response(null, {
        status: new URL(request.url).pathname === '/realms/master' ? 200 : 404,
      }),
  });
  fakes = {
    postgres: postgres.port,
    keycloak: keycloak.port ?? 0,
    stop() {
      postgres.stop(true);
      void keycloak.stop(true);
    },
  };
});

afterAll(async () => {
  fakes.stop();
  await host.close();
});

interface PuniScratch {
  readonly root: string;
  readonly world: string;
  readonly log: string;
  readonly bin: string;
  readonly config: string;
  readonly state: string;
}

function makeScratch(world: Omit<PuniFixtureWorld, 'ports'>): PuniScratch {
  const root = mkdtempSync(join(tmpdir(), 'puni-services-'));
  onTestFinished(() => {
    rmSync(root, { recursive: true, force: true });
  });
  const scratch = {
    root,
    world: join(root, 'world.json'),
    log: join(root, 'docker.log'),
    bin: join(root, 'bin'),
    config: join(root, 'config'),
    state: join(root, 'state'),
  };
  mkdirSync(scratch.bin);
  mkdirSync(scratch.config);
  writeFileSync(scratch.log, '');
  writeFileSync(
    join(scratch.bin, 'docker'),
    `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(stubDocker)} "$@"\n`,
  );
  chmodSync(join(scratch.bin, 'docker'), 0o755);
  writeWorld(scratch.world, {
    ports: { postgres: fakes.postgres, keycloak: fakes.keycloak },
    ...world,
  });
  return scratch;
}

/** Every docker argv the stub was given, in order. */
const dockerCalls = (scratch: PuniScratch): string[][] =>
  readFileSync(scratch.log, 'utf8')
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => JSON.parse(line) as string[]);

const callsOf = (scratch: PuniScratch, command: string) =>
  dockerCalls(scratch).filter((argv) => argv[0] === command);

/** The value of `name` in a docker run's `--env` settings. */
const settingOf = (argv: readonly string[], name: string): string | undefined =>
  argv
    .flatMap((arg, index) => (argv[index - 1] === '--env' ? [arg] : []))
    .find((setting) => setting.startsWith(`${name}=`))
    ?.slice(name.length + 1);

async function runPuni(
  scratch: PuniScratch,
  args: readonly string[],
  variables: Readonly<Record<string, string | undefined>> = { PUNI_STATE_HOME: scratch.state },
) {
  const child = Bun.spawn([process.execPath, entrypoint, 'dash', 'ops', 'services', ...args], {
    cwd: checkoutRoot,
    stdout: 'pipe',
    stderr: 'pipe',
    env: {
      ...process.env,
      PUNI_STATE_HOME: undefined,
      XDG_STATE_HOME: undefined,
      CLAUDECODE: '0',
      AGENT: '0',
      PATH: `${scratch.bin}:${process.env['PATH'] ?? ''}`,
      PUNI_CONFIG_HOME: scratch.config,
      PUNI_STUB_DOCKER_WORLD: scratch.world,
      PUNI_STUB_DOCKER_LOG: scratch.log,
      ...variables,
    },
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { code, stdout, stderr };
}

const localState = (scratch: PuniScratch): string =>
  join(scratch.state, 'puni-services', 'test-services-local.json');

const readState = (path: string): PuniTargetState =>
  JSON.parse(readFileSync(path, 'utf8')) as PuniTargetState;

const passwords = { postgres: 'a'.repeat(32), keycloak: 'b'.repeat(32) };

/** A running, healthy container of `service` on `target`, started from `image` with its password. */
function runningService(
  service: 'postgres' | 'keycloak',
  { target = 'local', image = pins[service] }: { target?: string; image?: string } = {},
): PuniFixtureContainer {
  const credential =
    service === 'postgres'
      ? `POSTGRES_PASSWORD=${passwords.postgres}`
      : `KC_BOOTSTRAP_ADMIN_PASSWORD=${passwords.keycloak}`;
  return {
    image,
    running: true,
    health: 'healthy',
    env: [credential],
    labels: {
      'puni.services': 'puni-services',
      'puni.services.target': target,
      'puni.services.service': service,
    },
  };
}

const bothRunning = () => ({
  'puni-services-local-postgres': runningService('postgres'),
  'puni-services-local-keycloak': runningService('keycloak'),
});

/** A lease a process of another machine holds until 2099. */
const liveLease = {
  database: `puni_lease_${'c'.repeat(32)}`,
  comment: JSON.stringify({
    owner: 'another-boot pid:[1] 7 7',
    expires: '2099-01-01T00:00:00.000Z',
  }),
};

describe('puni dash ops services, spawned with a stub docker on PATH', () => {
  test(
    '[p10] up runs each pinned image on loopback with a Docker-chosen port and generated credentials',
    async () => {
      const scratch = makeScratch({ containers: {}, leases: [] });
      const ran = await runPuni(scratch, ['up']);
      expect(ran.stderr).toBe('');
      expect(ran.code).toBe(0);
      const runs = callsOf(scratch, 'run');
      expect(runs.map((argv) => argv[argv.indexOf('--name') + 1])).toEqual([
        'puni-services-local-postgres',
        'puni-services-local-keycloak',
      ]);
      const [postgres = [], keycloak = []] = runs;
      expect(postgres).toContain(pins.postgres);
      expect(keycloak).toContain(pins.keycloak);
      expect(pins.postgres).toMatch(/@sha256:[\da-f]{64}$/u);
      expect(postgres[postgres.indexOf('--publish') + 1]).toBe('127.0.0.1::5432');
      expect(keycloak[keycloak.indexOf('--publish') + 1]).toBe('127.0.0.1::8080');
      expect(postgres.filter((arg) => arg.includes('trust'))).toEqual([]);
      const postgresPassword = settingOf(postgres, 'POSTGRES_PASSWORD');
      const keycloakPassword = settingOf(keycloak, 'KC_BOOTSTRAP_ADMIN_PASSWORD');
      expect(postgresPassword).toMatch(/^[\da-f]{32}$/u);
      expect(keycloakPassword).toMatch(/^[\da-f]{32}$/u);
      expect(postgresPassword).not.toBe(keycloakPassword);
      expect(postgres).toContain('puni.services.target=local');
      const state = readState(localState(scratch));
      expect(state.credentials).toEqual({
        postgresPassword: postgresPassword ?? '',
        keycloakAdminPassword: keycloakPassword ?? '',
      });
      expect(state.services.postgres).toEqual({ pin: pins.postgres, port: fakes.postgres });
      expect(ran.stdout).toContain(
        `started postgres in puni-services-local-postgres at 127.0.0.1:${String(fakes.postgres)}`,
      );
    },
    cliCaseMs,
  );

  test(
    '[p10] up reuses a healthy running service and starts nothing',
    async () => {
      const scratch = makeScratch({ containers: bothRunning(), leases: [] });
      const ran = await runPuni(scratch, ['up']);
      expect(ran.code).toBe(0);
      expect(callsOf(scratch, 'run')).toEqual([]);
      expect(ran.stdout).toContain('reused postgres');
      expect(ran.stdout).toContain('reused keycloak');
    },
    cliCaseMs,
  );

  test(
    '[p20] up refuses on drift naming down then up',
    async () => {
      const drifted = `postgres:16-alpine@sha256:${'0'.repeat(64)}`;
      const scratch = makeScratch({
        containers: {
          ...bothRunning(),
          'puni-services-local-postgres': runningService('postgres', { image: drifted }),
        },
        leases: [],
      });
      const ran = await runPuni(scratch, ['up', 'postgres']);
      expect(ran.code).toBe(refusedExit);
      expect(ran.stderr).toContain(drifted);
      expect(ran.stderr).toContain(pins.postgres);
      expect(ran.stderr).toContain(
        'run puni dash ops services down postgres --target local, then puni dash ops services up postgres --target local',
      );
      expect(callsOf(scratch, 'rm')).toEqual([]);
      expect(callsOf(scratch, 'run')).toEqual([]);
    },
    cliCaseMs,
  );

  test(
    '[p20] up restarts a stopped Postgres in place, keeping its leases',
    async () => {
      const stopped = { ...runningService('postgres'), running: false };
      const scratch = makeScratch({
        containers: { 'puni-services-local-postgres': stopped },
        leases: [liveLease],
      });
      const ran = await runPuni(scratch, ['up', 'postgres']);
      expect(ran.code).toBe(0);
      expect(callsOf(scratch, 'start')).toEqual([['start', 'puni-services-local-postgres']]);
      expect(callsOf(scratch, 'rm')).toEqual([]);
      expect(callsOf(scratch, 'run')).toEqual([]);
      const world = worldAt(scratch.world);
      expect(world.containers['puni-services-local-postgres']?.running).toBe(true);
      expect(world.leases).toEqual([liveLease]);
    },
    cliCaseMs,
  );

  test(
    '[p20] up refuses a stopped Postgres of another image, removing nothing',
    async () => {
      const drifted = `postgres:16-alpine@sha256:${'0'.repeat(64)}`;
      const stopped = { ...runningService('postgres', { image: drifted }), running: false };
      const scratch = makeScratch({
        containers: { 'puni-services-local-postgres': stopped },
        leases: [liveLease],
      });
      const ran = await runPuni(scratch, ['up', 'postgres']);
      expect(ran.code).toBe(refusedExit);
      expect(ran.stderr).toContain(drifted);
      expect(callsOf(scratch, 'rm')).toEqual([]);
      expect(callsOf(scratch, 'run')).toEqual([]);
      expect(callsOf(scratch, 'start')).toEqual([]);
      expect(worldAt(scratch.world).leases).toEqual([liveLease]);
    },
    cliCaseMs,
  );

  test(
    '[p20] up refuses a pinned container that reports no Docker health, removing nothing',
    async () => {
      const unchecked = { ...runningService('postgres'), health: 'none' as const };
      const scratch = makeScratch({
        containers: { 'puni-services-local-postgres': unchecked },
        leases: [],
      });
      const ran = await runPuni(scratch, ['up', 'postgres']);
      expect(ran.code).toBe(refusedExit);
      expect(ran.stderr).toContain('puni-services-local-postgres reports no Docker health check');
      expect(ran.stderr).toContain('puni dash ops services down postgres --target local');
      expect(callsOf(scratch, 'rm')).toEqual([]);
      expect(callsOf(scratch, 'run')).toEqual([]);
    },
    cliCaseMs,
  );

  test(
    '[p20] down of Postgres refuses for an unexpired lease whose holder has exited',
    async () => {
      // A process of this machine that has ended: this boot and pid namespace, no such process.
      const scope = `${readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim()} ${readlinkSync('/proc/self/ns/pid')}`;
      const orphaned = {
        database: `puni_lease_${'d'.repeat(32)}`,
        comment: JSON.stringify({
          owner: `${scope} 999999999 1`,
          expires: '2099-01-01T00:00:00.000Z',
        }),
      };
      const scratch = makeScratch({ containers: bothRunning(), leases: [orphaned] });
      const refused = await runPuni(scratch, ['down', 'postgres']);
      expect(refused.code).toBe(refusedExit);
      expect(refused.stderr).toContain('1 lease of Postgres on the service target local is live');
      expect(callsOf(scratch, 'rm')).toEqual([]);
      expect(worldAt(scratch.world).leases).toEqual([orphaned]);
    },
    cliCaseMs,
  );

  test(
    "[p20] down removes only the target's own services",
    async () => {
      const others = {
        'puni-services-m4-postgres': runningService('postgres', { target: 'm4' }),
        'puni-test-postgres-1': {
          ...runningService('postgres'),
          labels: { 'puni.test-process': 'x' },
        },
        'puni-vm-t1bast1': { ...runningService('postgres'), labels: {} },
        'puni-shared-keycloak': { ...runningService('keycloak'), labels: {} },
      };
      const scratch = makeScratch({ containers: { ...bothRunning(), ...others }, leases: [] });
      const ran = await runPuni(scratch, ['down']);
      expect(ran.stderr).toBe('');
      expect(ran.code).toBe(0);
      const removed = callsOf(scratch, 'rm').flatMap((argv) =>
        argv.slice(1).filter((arg) => !arg.startsWith('--')),
      );
      expect(removed.toSorted()).toEqual([
        'puni-services-local-keycloak',
        'puni-services-local-postgres',
      ]);
      for (const argv of callsOf(scratch, 'ps'))
        expect(argv).toContain('label=puni.services.target=local');
      expect(Object.keys(worldAt(scratch.world).containers).toSorted()).toEqual(
        Object.keys(others).toSorted(),
      );
      expect(existsSync(localState(scratch))).toBe(false);
    },
    cliCaseMs,
  );

  test(
    '[p20] two concurrent up commands leave one set of containers and matching state',
    async () => {
      const scratch = makeScratch({ containers: {}, leases: [] });
      const [first, second] = await Promise.all([
        runPuni(scratch, ['up']),
        runPuni(scratch, ['up']),
      ]);
      expect([first.code, second.code]).toEqual([0, 0]);
      const runs = callsOf(scratch, 'run').map((argv) => argv[argv.indexOf('--name') + 1]);
      expect(runs.toSorted()).toEqual([
        'puni-services-local-keycloak',
        'puni-services-local-postgres',
      ]);
      const { containers } = worldAt(scratch.world);
      const state = readState(localState(scratch));
      expect(containers['puni-services-local-postgres']?.env).toContain(
        `POSTGRES_PASSWORD=${state.credentials.postgresPassword}`,
      );
      expect(containers['puni-services-local-keycloak']?.env).toContain(
        `KC_BOOTSTRAP_ADMIN_PASSWORD=${state.credentials.keycloakAdminPassword}`,
      );
    },
    cliCaseMs,
  );

  test(
    '[p10] up after an interrupted up adopts the running container and rebuilds the state',
    async () => {
      const scratch = makeScratch({ containers: bothRunning(), leases: [] });
      const ran = await runPuni(scratch, ['up']);
      expect(ran.code).toBe(0);
      expect(callsOf(scratch, 'run')).toEqual([]);
      const path = localState(scratch);
      expect(statSync(path).mode & 0o777).toBe(0o600);
      expect(readState(path)).toEqual({
        target: 'local',
        credentials: {
          keycloakAdminPassword: passwords.keycloak,
          postgresPassword: passwords.postgres,
        },
        services: {
          postgres: { pin: pins.postgres, port: fakes.postgres },
          keycloak: { pin: pins.keycloak, port: fakes.keycloak },
        },
      });
    },
    cliCaseMs,
  );

  test(
    '[p20] down of Postgres refuses while a lease is live unless forced',
    async () => {
      const scratch = makeScratch({ containers: bothRunning(), leases: [liveLease] });
      for (const args of [['down', 'postgres'], ['down']]) {
        const refused = await runPuni(scratch, args);
        expect(refused.code).toBe(refusedExit);
        expect(refused.stderr).toContain('1 lease of Postgres on the service target local is live');
        expect(refused.stderr).toContain('--force');
        expect(callsOf(scratch, 'rm')).toEqual([]);
        expect(worldAt(scratch.world).hold).toBeUndefined();
      }
      const forced = await runPuni(scratch, ['down', 'postgres', '--force']);
      expect(forced.code).toBe(0);
      expect(forced.stdout).toContain('dropped 1 Postgres leases');
      const world = worldAt(scratch.world);
      expect(world.leases).toEqual([]);
      expect(Object.keys(world.containers)).toEqual(['puni-services-local-keycloak']);
    },
    cliCaseMs * 2,
  );

  test(
    '[p20] down of a stopped Postgres refuses unless forced, as its leases cannot be read',
    async () => {
      const stopped = { ...runningService('postgres'), running: false };
      const scratch = makeScratch({
        containers: { 'puni-services-local-postgres': stopped },
        leases: [liveLease],
      });
      for (const args of [['down', 'postgres'], ['down']]) {
        const refused = await runPuni(scratch, args);
        expect(refused.code).toBe(refusedExit);
        expect(refused.stderr).toContain('puni-services-local-postgres is not running');
        expect(refused.stderr).toContain('puni dash ops services up postgres --target local');
        expect(refused.stderr).toContain('--force');
        expect(callsOf(scratch, 'rm')).toEqual([]);
      }
      const forced = await runPuni(scratch, ['down', 'postgres', '--force']);
      expect(forced.code).toBe(0);
      expect(Object.keys(worldAt(scratch.world).containers)).toEqual([]);
      const again = await runPuni(scratch, ['down', 'postgres']);
      expect(again.code).toBe(0);
    },
    cliCaseMs * 2,
  );

  test(
    '[p20] the CLI offers no way to change the services namespace',
    async () => {
      const scratch = makeScratch({ containers: {}, leases: [] });
      const xdg = join(scratch.root, 'xdg');
      const elsewhere = join(scratch.root, 'elsewhere');
      const namespaceLike = {
        PUNI_STATE_HOME: undefined,
        XDG_STATE_HOME: xdg,
        PUNI_SERVICES_PREFIX: 'puni-elsewhere',
        PUNI_SERVICES_LABEL: 'puni.services=puni-elsewhere',
        PUNI_SERVICES_STATE_DIRECTORY: elsewhere,
        PUNI_SERVICES_NAMESPACE: 'puni-elsewhere',
        PUNI_TEST_SERVICES_NAMESPACE: 'puni-elsewhere',
      };
      const refused = await runPuni(
        scratch,
        ['up', '--namespace', 'puni-elsewhere'],
        namespaceLike,
      );
      expect(refused.code).not.toBe(0);
      expect(dockerCalls(scratch)).toEqual([]);
      const ran = await runPuni(scratch, ['up', '--target', 'local'], namespaceLike);
      expect(ran.code).toBe(0);
      const runs = callsOf(scratch, 'run');
      expect(runs.map((argv) => argv[argv.indexOf('--name') + 1])).toEqual([
        'puni-services-local-postgres',
        'puni-services-local-keycloak',
      ]);
      for (const argv of runs) expect(argv).toContain('puni.services=puni-services');
      const { stateDirectory } = servicesNamespaceIn(join(xdg, 'puni'));
      expect(existsSync(join(stateDirectory, 'test-services-local.json'))).toBe(true);
      expect(existsSync(elsewhere)).toBe(false);
    },
    cliCaseMs,
  );

  test(
    '[p20] down keycloak keeps Postgres, its leases and its state',
    async () => {
      for (const args of [
        ['down', 'keycloak'],
        ['down', 'keycloak', '--force'],
      ]) {
        const scratch = makeScratch({ containers: bothRunning(), leases: [liveLease] });
        expect((await runPuni(scratch, ['up'])).code).toBe(0);
        const before = readState(localState(scratch));
        const ran = await runPuni(scratch, args);
        expect(ran.code).toBe(0);
        expect(ran.stdout).toBe('removed puni-services-local-keycloak\n');
        expect(callsOf(scratch, 'exec')).toEqual([]);
        const world = worldAt(scratch.world);
        expect(world.leases).toEqual([liveLease]);
        expect(Object.keys(world.containers)).toEqual(['puni-services-local-postgres']);
        const kept = Object.fromEntries(
          Object.entries(before.services).filter(([service]) => service !== 'keycloak'),
        );
        expect(readState(localState(scratch))).toEqual({ ...before, services: kept });
      }
    },
    cliCaseMs * 2,
  );

  test(
    '[p20] down keycloak keeps the state entry of a stopped, unselected Postgres',
    async () => {
      const scratch = makeScratch({ containers: bothRunning(), leases: [liveLease] });
      expect((await runPuni(scratch, ['up'])).code).toBe(0);
      const before = readState(localState(scratch));
      const world = worldAt(scratch.world);
      const postgres = world.containers['puni-services-local-postgres'];
      if (postgres === undefined) throw new Error('the stub world has no Postgres after up');
      const containers = {
        ...world.containers,
        'puni-services-local-postgres': { ...postgres, running: false },
      };
      writeFileSync(scratch.world, JSON.stringify({ ...world, containers }));
      const ran = await runPuni(scratch, ['down', 'keycloak']);
      expect(ran.code).toBe(0);
      expect(readState(localState(scratch)).services.postgres).toEqual(before.services.postgres);
      expect(worldAt(scratch.world).leases).toEqual([liveLease]);
    },
    cliCaseMs,
  );

  test(
    '[p20] every services command refuses a remote target, naming it, before docker runs',
    async () => {
      const scratch = makeScratch({ containers: {}, leases: [] });
      writeFileSync(
        join(scratch.config, 'test-services.json'),
        JSON.stringify({ default: 'm4', targets: { m4: { ssh: 'm4-alias' } } }),
      );
      for (const args of [['up'], ['down', '--target', 'm4']]) {
        const refused = await runPuni(scratch, args);
        expect(refused.code).toBe(refusedExit);
        expect(refused.stderr).toContain('the service target m4 is remote');
      }
      expect(dockerCalls(scratch)).toEqual([]);
    },
    cliCaseMs,
  );
});
