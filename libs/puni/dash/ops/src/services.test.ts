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

/** The variables of a services run, unset around the CLI so only what it adds is seen. */
const unsetServiceVariables = {
  PUNI_TEST_POSTGRES_URL: undefined,
  PUNI_TEST_KEYCLOAK_URL: undefined,
  PUNI_TEST_SERVICES_TARGET: undefined,
  PUNI_TEST_LEASE_SCOPE: undefined,
  PUNI_TEST_SERVICES_FINGERPRINT: undefined,
};

const variablesOf = (scratch: PuniScratch) => ({
  PUNI_STATE_HOME: scratch.state,
  ...unsetServiceVariables,
});

/**
 * The state of the target local, as up writes it, calling up `services` at their ports: the
 * fakes' unless given, each started from its CI pin unless `startedFrom` names another.
 */
function writeLocalState(
  scratch: PuniScratch,
  services: Partial<Record<'postgres' | 'keycloak', number>>,
  startedFrom: Partial<Record<'postgres' | 'keycloak', string>> = {},
): void {
  const directory = join(scratch.state, 'puni-services');
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const state: PuniTargetState = {
    target: 'local',
    credentials: {
      postgresPassword: passwords.postgres,
      keycloakAdminPassword: passwords.keycloak,
    },
    services: Object.fromEntries(
      Object.entries(services).map(([service, port]) => [
        service,
        {
          pin:
            startedFrom[service === 'postgres' ? 'postgres' : 'keycloak'] ??
            pins[service === 'postgres' ? 'postgres' : 'keycloak'],
          port,
        },
      ]),
    ),
  };
  writeFileSync(localState(scratch), JSON.stringify(state), { mode: 0o600 });
}

/**
 * `services run` of a command that writes the PUNI_TEST_* variables it sees, one per line, to a
 * file and exits with `exitCode`, from an environment holding only the PUNI_TEST_* variables of
 * `inherited`: answers the run and those lines, undefined when the command did not start.
 */
async function runRecording(
  scratch: PuniScratch,
  {
    exitCode = 0,
    inherited = {},
  }: { exitCode?: number; inherited?: Readonly<Record<string, string>> } = {},
) {
  const seen = join(scratch.root, `seen-${crypto.randomUUID()}`);
  const script = 'env | grep "^PUNI_TEST_" | sort > "$0"; exit "$1"';
  const ran = await runPuni(scratch, ['run', '--', 'sh', '-c', script, seen, String(exitCode)], {
    ...variablesOf(scratch),
    ...inherited,
  });
  const lines = existsSync(seen)
    ? readFileSync(seen, 'utf8')
        .split('\n')
        .filter((line) => line !== '')
    : undefined;
  return { ...ran, seen: lines };
}

/** The PUNI_TEST_* lines a command recorded, by variable. */
const variablesSeen = (lines: readonly string[] | undefined): Record<string, string> =>
  Object.fromEntries(
    (lines ?? []).map((line) => [
      line.slice(0, line.indexOf('=')),
      line.slice(line.indexOf('=') + 1),
    ]),
  );

/**
 * The fingerprint services run gives the target local with `up` answering from their CI pins: a
 * SHA-256 of the target and each pin, so it is pinned here without the library computing it.
 */
const fingerprintOfLocal = (up: readonly ('postgres' | 'keycloak')[]): string =>
  new Bun.CryptoHasher('sha256')
    .update(
      JSON.stringify({
        target: 'local',
        services: (['postgres', 'keycloak'] as const)
          .filter((service) => up.includes(service))
          .map((service) => [service, pins[service]]),
      }),
    )
    .digest('hex');

/** A scratch with `up` running on the stub and called up by the state of the target local. */
function makeScratchWithUp(up: readonly ('postgres' | 'keycloak')[]): PuniScratch {
  const scratch = makeScratch({
    containers: Object.fromEntries(
      up.map((service) => [`puni-services-local-${service}`, runningService(service)]),
    ),
    leases: [],
  });
  if (up.length > 0) {
    writeLocalState(scratch, Object.fromEntries(up.map((service) => [service, fakes[service]])));
  }
  return scratch;
}

/** URLs of services outside the requested target, as an outer shell would export them. */
const handExported = {
  PUNI_TEST_POSTGRES_URL: 'postgres://127.0.0.1:1/puni_outer',
  PUNI_TEST_KEYCLOAK_URL: 'http://127.0.0.1:2/',
};

/** The lease databases the stub's Postgres was asked to create. */
const createdLeases = (scratch: PuniScratch): string[] =>
  callsOf(scratch, 'exec').flatMap((argv) =>
    argv.flatMap((arg) => /^--command=CREATE DATABASE (\w+)$/u.exec(arg)?.[1] ?? []),
  );

/** A port of 127.0.0.1 where nothing listens: one a server just gave back. */
async function closedPort(): Promise<number> {
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response(null) });
  const port = server.port ?? 0;
  await server.stop(true);
  return port;
}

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
      for (const args of [
        ['up'],
        ['down', '--target', 'm4'],
        ['status'],
        ['env'],
        ['run', '--', 'true'],
      ]) {
        const refused = await runPuni(scratch, args);
        expect(refused.code).toBe(refusedExit);
        expect(refused.stderr).toContain('the service target m4 is remote');
      }
      expect(dockerCalls(scratch)).toEqual([]);
    },
    cliCaseMs,
  );

  test(
    '[p10] status shows health, port, pin, drift, memory, uptime and leases with passwords masked',
    async () => {
      const drifted = `quay.io/keycloak/keycloak:26.0@sha256:${'0'.repeat(64)}`;
      const anHourAgo = new Date(Date.now() - 3_600_000 - 5 * 60_000).toISOString();
      const scratch = makeScratch({
        containers: {
          'puni-services-local-postgres': {
            ...runningService('postgres'),
            memory: '42.5MiB',
            startedAt: anHourAgo,
          },
          'puni-services-local-keycloak': {
            ...runningService('keycloak', { image: drifted }),
            memory: '612MiB',
          },
        },
        leases: [liveLease],
      });
      const ran = await runPuni(scratch, ['status']);
      expect(ran.stderr).toBe('');
      expect(ran.code).toBe(0);
      const postgres = ran.stdout.slice(
        ran.stdout.indexOf('postgres: '),
        ran.stdout.indexOf('keycloak: '),
      );
      const keycloak = ran.stdout.slice(ran.stdout.indexOf('keycloak: '));
      expect(postgres).toContain('postgres: puni-services-local-postgres');
      expect(postgres).toContain('health: running, healthy');
      expect(postgres).toContain(`port: 127.0.0.1:${String(fakes.postgres)}`);
      expect(postgres).toContain(`image: ${pins.postgres}`);
      expect(postgres).toContain(`pin: ${pins.postgres}`);
      expect(postgres).toContain('drift: none');
      expect(postgres).toContain('memory: 42.5MiB');
      expect(postgres).toContain('uptime: 1h 5m');
      expect(postgres).toContain(
        `${liveLease.database}: held, owner another-boot pid:[1] 7 7, expires 2099-01-01T00:00:00.000Z`,
      );
      expect(postgres).toContain('password: aaaa…');
      expect(keycloak).toContain(`image: ${drifted}`);
      expect(keycloak).toContain(`pin: ${pins.keycloak}`);
      expect(keycloak).toContain('drift: DRIFTED');
      expect(keycloak).toContain('memory: 612MiB');
      expect(keycloak).toContain('password: bbbb…');
      for (const password of Object.values(passwords)) {
        expect(ran.stdout).not.toContain(password);
        expect(ran.stdout).not.toContain(password.slice(0, password.length / 2 + 1));
      }
      // status changes nothing: no state is written, no container started or removed.
      expect(existsSync(localState(scratch))).toBe(false);
      for (const command of ['run', 'rm', 'start']) expect(callsOf(scratch, command)).toEqual([]);
    },
    cliCaseMs,
  );

  test(
    '[p10] status lists test containers, test VMs and controller containers with their memory',
    async () => {
      const scratch = makeScratch({
        containers: {
          'puni-test-postgres-1': {
            ...runningService('postgres'),
            labels: { 'puni.test-process': 'x' },
            memory: '300MiB',
          },
          'puni-test-left-2': {
            ...runningService('postgres'),
            labels: { 'puni.test-process': 'y' },
            running: false,
          },
          'puni-vm-t1bast1': { ...runningService('postgres'), labels: {}, memory: '2.1GiB' },
          'puni-converge-t1bast1': { ...runningService('postgres'), labels: {}, memory: '150MiB' },
          'someone-else': { ...runningService('postgres'), labels: {}, memory: '9MiB' },
        },
        leases: [],
      });
      const ran = await runPuni(scratch, ['status']);
      expect(ran.stderr).toBe('');
      expect(ran.code).toBe(0);
      expect(ran.stdout).toContain('postgres: not up\nkeycloak: not up\n');
      expect(ran.stdout).toContain(
        [
          'test containers, test VMs and converge controllers:',
          '  puni-converge-t1bast1: converge controller, memory 150MiB',
          '  puni-test-postgres-1: test container, memory 300MiB',
          '  puni-vm-t1bast1: test VM, memory 2.1GiB',
        ].join('\n'),
      );
      expect(ran.stdout).not.toContain('puni-test-left-2');
      expect(ran.stdout).not.toContain('someone-else');
      expect(ran.stdout).toMatch(/^MemAvailable: \d+\.\d\d GiB$/mu);
    },
    cliCaseMs,
  );

  test(
    '[p20] env and run stop naming the service and the up command when it does not answer',
    async () => {
      for (const service of ['keycloak', 'postgres'] as const) {
        const scratch = makeScratch({ containers: bothRunning(), leases: [] });
        writeLocalState(scratch, {
          postgres: service === 'postgres' ? await closedPort() : fakes.postgres,
          keycloak: service === 'keycloak' ? await closedPort() : fakes.keycloak,
        });
        const named = `puni dash ops services up ${service} --target local`;
        const env = await runPuni(scratch, ['env'], variablesOf(scratch));
        expect(env.code).toBe(refusedExit);
        expect(env.stdout).toBe('');
        expect(env.stderr).toContain(`${service} of the service target local`);
        expect(env.stderr).toContain(named);
        const ran = await runRecording(scratch);
        expect(ran.code).toBe(refusedExit);
        expect(ran.seen).toBeUndefined();
        expect(ran.stderr).toContain(`${service} of the service target local`);
        expect(ran.stderr).toContain(named);
        expect(createdLeases(scratch)).toEqual([]);
      }
    },
    cliCaseMs * 2,
  );

  test(
    '[p20] with no services up run gives the command only the fingerprint of no services',
    async () => {
      const scratch = makeScratch({ containers: {}, leases: [] });
      for (const code of [0, 7]) {
        const stale = 'f'.repeat(64);
        const ran = await runRecording(scratch, {
          exitCode: code,
          inherited: { PUNI_TEST_SERVICES_FINGERPRINT: stale, ...handExported },
        });
        expect(ran.stderr).toBe('');
        expect(ran.code).toBe(code);
        // A gate under PUNI_TEST_SERVICES_TARGET finds the fingerprint set and runs its parts
        // instead of starting services run again; the command uses no service outside the empty
        // set its fingerprint names, so an inherited one is replaced and the URLs are removed.
        expect(fingerprintOfLocal([])).not.toBe(stale);
        expect(ran.seen).toEqual([`PUNI_TEST_SERVICES_FINGERPRINT=${fingerprintOfLocal([])}`]);
      }
      expect(dockerCalls(scratch)).toEqual([]);
      const env = await runPuni(scratch, ['env'], variablesOf(scratch));
      expect(env.code).toBe(0);
      expect(env.stdout).toBe(
        '# no shared test service of the service target local is up; start them with puni dash ops services up --target local\n',
      );
    },
    cliCaseMs,
  );

  test(
    '[p10] env prints the Keycloak URL and names services run for Postgres',
    async () => {
      const scratch = makeScratch({ containers: bothRunning(), leases: [] });
      writeLocalState(scratch, { postgres: fakes.postgres, keycloak: fakes.keycloak });
      const env = await runPuni(scratch, ['env'], variablesOf(scratch));
      expect(env.stderr).toBe('');
      expect(env.code).toBe(0);
      const keycloakUrl = `http://admin:${passwords.keycloak}@127.0.0.1:${String(fakes.keycloak)}/`;
      expect(env.stdout).toContain(`export PUNI_TEST_KEYCLOAK_URL='${keycloakUrl}'\n`);
      expect(env.stdout).toContain('# Postgres is up');
      expect(env.stdout).toContain('puni dash ops services run -- <command>');
      expect(env.stdout).not.toContain('PUNI_TEST_POSTGRES_URL');
      expect(env.stdout).not.toContain(passwords.postgres);
      // A shell that evaluates it gets the URL.
      const shell = Bun.spawnSync([
        'sh',
        '-c',
        'eval "$0"; printf %s "$PUNI_TEST_KEYCLOAK_URL"',
        env.stdout,
      ]);
      expect(shell.stdout.toString()).toBe(keycloakUrl);
      expect(createdLeases(scratch)).toEqual([]);
      expect(worldAt(scratch.world).leases).toEqual([]);
    },
    cliCaseMs,
  );

  test(
    '[p10] run and env hand out exactly the services that are up, in all four combinations',
    async () => {
      const combinations = [[], ['keycloak'], ['postgres'], ['postgres', 'keycloak']] as const;
      for (const up of combinations) {
        const isUp = (service: 'postgres' | 'keycloak') =>
          (up as readonly string[]).includes(service);
        const scratch = makeScratch({
          containers: Object.fromEntries(
            up.map((service) => [`puni-services-local-${service}`, runningService(service)]),
          ),
          leases: [],
        });
        if (up.length > 0) {
          writeLocalState(
            scratch,
            Object.fromEntries(up.map((service) => [service, fakes[service]])),
          );
        }
        const ran = await runRecording(scratch);
        expect(ran.stderr).toBe('');
        expect(ran.code).toBe(0);
        const seen = Object.fromEntries(
          (ran.seen ?? []).map((line) => [
            line.slice(0, line.indexOf('=')),
            line.slice(line.indexOf('=') + 1),
          ]),
        );
        // The fingerprint is set whatever is up, none included.
        const expected: Record<string, string> = {
          PUNI_TEST_SERVICES_FINGERPRINT: seen['PUNI_TEST_SERVICES_FINGERPRINT'] ?? '',
        };
        expect(seen['PUNI_TEST_SERVICES_FINGERPRINT']).toMatch(/^[\da-f]{64}$/u);
        if (up.length > 0) {
          expected['PUNI_TEST_SERVICES_TARGET'] = 'local';
          expected['PUNI_TEST_LEASE_SCOPE'] = 'command';
        }
        if (isUp('keycloak')) {
          expected['PUNI_TEST_KEYCLOAK_URL'] =
            `http://admin:${passwords.keycloak}@127.0.0.1:${String(fakes.keycloak)}/`;
        }
        const created = createdLeases(scratch);
        if (isUp('postgres')) {
          expect(created).toHaveLength(1);
          expected['PUNI_TEST_POSTGRES_URL'] =
            `postgres://postgres:${passwords.postgres}@127.0.0.1:${String(fakes.postgres)}/${created[0] ?? ''}`;
        } else {
          expect(created).toEqual([]);
        }
        expect(seen).toEqual(expected);
        // The lease is released when the command ends.
        expect(worldAt(scratch.world).leases).toEqual([]);

        const env = await runPuni(scratch, ['env'], variablesOf(scratch));
        expect(env.code).toBe(0);
        expect(env.stdout.includes('export PUNI_TEST_KEYCLOAK_URL=')).toBe(isUp('keycloak'));
        expect(env.stdout.includes('services run -- <command>')).toBe(isUp('postgres'));
        expect(env.stdout.includes('no shared test service')).toBe(up.length === 0);
        expect(env.stdout).not.toContain('PUNI_TEST_POSTGRES_URL');
        expect(createdLeases(scratch)).toEqual(created);
      }
    },
    cliCaseMs * 3,
  );

  test(
    '[p20] the fingerprint changes with the service set and pins and holds no secret',
    async () => {
      /** The fingerprint services run hands its command with `services` up, started from `startedFrom`. */
      const fingerprintOf = async (
        services: readonly ('postgres' | 'keycloak')[],
        startedFrom: Partial<Record<'postgres' | 'keycloak', string>> = {},
      ) => {
        const scratch = makeScratch({
          containers: Object.fromEntries(
            services.map((service) => [`puni-services-local-${service}`, runningService(service)]),
          ),
          leases: [],
        });
        writeLocalState(
          scratch,
          Object.fromEntries(services.map((service) => [service, fakes[service]])),
          startedFrom,
        );
        const ran = await runRecording(scratch);
        expect([ran.code, ran.stderr]).toEqual([0, '']);
        const line = (ran.seen ?? []).find((seen) =>
          seen.startsWith('PUNI_TEST_SERVICES_FINGERPRINT='),
        );
        return line?.slice('PUNI_TEST_SERVICES_FINGERPRINT='.length) ?? '';
      };
      const otherPin = `postgres:16-alpine@sha256:${'0'.repeat(64)}`;
      const none = await fingerprintOf([]);
      const keycloakOnly = await fingerprintOf(['keycloak']);
      const both = await fingerprintOf(['postgres', 'keycloak']);
      const bothAgain = await fingerprintOf(['postgres', 'keycloak']);
      const changedPin = await fingerprintOf(['postgres', 'keycloak'], { postgres: otherPin });
      expect(both).toBe(bothAgain);
      expect(new Set([none, keycloakOnly, both, changedPin]).size).toBe(4);
      for (const fingerprint of [none, keycloakOnly, both, changedPin]) {
        expect(fingerprint).toMatch(/^[\da-f]{64}$/u);
        for (const secret of [
          passwords.postgres,
          passwords.keycloak,
          `:${String(fakes.postgres)}`,
          `:${String(fakes.keycloak)}`,
          '127.0.0.1',
          'local',
        ]) {
          expect(fingerprint).not.toContain(secret);
        }
      }
    },
    cliCaseMs * 2,
  );

  test(
    '[p20] a nested run whose services changed after Nx keyed it fails before it takes a lease',
    async () => {
      // The outer gate keyed its targets with no service up; Postgres came up since.
      const scratch = makeScratchWithUp(['postgres']);
      const inherited = fingerprintOfLocal([]);
      const fresh = fingerprintOfLocal(['postgres']);
      const ran = await runRecording(scratch, {
        inherited: {
          PUNI_TEST_SERVICES_TARGET: 'local',
          PUNI_TEST_SERVICES_FINGERPRINT: inherited,
        },
      });
      expect(ran.code).toBe(refusedExit);
      expect(ran.seen).toBeUndefined();
      expect(createdLeases(scratch)).toEqual([]);
      for (const named of [
        `PUNI_TEST_SERVICES_FINGERPRINT is ${inherited}`,
        `the service target local now give ${fresh}`,
        'they changed after Nx keyed this run',
        'with PUNI_TEST_SERVICES_TARGET kept and PUNI_TEST_SERVICES_FINGERPRINT unset',
        'env -u PUNI_TEST_SERVICES_FINGERPRINT bun run gate',
        'a plain retry in the same marked session hands Nx the stale fingerprint again',
      ]) {
        expect(ran.stderr).toContain(named);
      }
    },
    cliCaseMs,
  );

  test(
    "[p20] a run of a target with no service up under another target's marker refuses",
    async () => {
      const scratch = makeScratchWithUp([]);
      const ran = await runRecording(scratch, {
        inherited: {
          PUNI_TEST_SERVICES_TARGET: 'other',
          PUNI_TEST_SERVICES_FINGERPRINT: 'e'.repeat(64),
        },
      });
      expect(ran.code).toBe(refusedExit);
      expect(ran.seen).toBeUndefined();
      expect(ran.stderr).toContain(
        'PUNI_TEST_SERVICES_TARGET names the service target other, but services run was asked for local, which has no service up',
      );
    },
    cliCaseMs,
  );

  test(
    '[p20] the command gets only the URLs of the services its target has up, whatever it inherits',
    async () => {
      const keycloakUrl = `http://admin:${passwords.keycloak}@127.0.0.1:${String(fakes.keycloak)}/`;
      const keycloakOnly = {
        PUNI_TEST_SERVICES_TARGET: 'local',
        PUNI_TEST_LEASE_SCOPE: 'command',
        PUNI_TEST_SERVICES_FINGERPRINT: fingerprintOfLocal(['keycloak']),
        PUNI_TEST_KEYCLOAK_URL: keycloakUrl,
      };
      // A switch from a Postgres-backed target to the Keycloak-only local.
      const switched = await runRecording(makeScratchWithUp(['keycloak']), {
        inherited: {
          PUNI_TEST_SERVICES_TARGET: 'other',
          PUNI_TEST_SERVICES_FINGERPRINT: 'e'.repeat(64),
          PUNI_TEST_POSTGRES_URL: handExported.PUNI_TEST_POSTGRES_URL,
        },
      });
      expect([switched.code, switched.stderr]).toEqual([0, '']);
      expect(variablesSeen(switched.seen)).toEqual(keycloakOnly);
      // A hand-exported database with no marker.
      const unmarked = await runRecording(makeScratchWithUp(['keycloak']), {
        inherited: { PUNI_TEST_POSTGRES_URL: handExported.PUNI_TEST_POSTGRES_URL },
      });
      expect([unmarked.code, unmarked.stderr]).toEqual([0, '']);
      expect(variablesSeen(unmarked.seen)).toEqual(keycloakOnly);
      // A retry of the same target after Keycloak went down: its marker kept, no fingerprint.
      const retried = makeScratchWithUp(['postgres']);
      const retry = await runRecording(retried, {
        inherited: { PUNI_TEST_SERVICES_TARGET: 'local', ...handExported },
      });
      expect([retry.code, retry.stderr]).toEqual([0, '']);
      const [lease] = createdLeases(retried);
      expect(variablesSeen(retry.seen)).toEqual({
        PUNI_TEST_SERVICES_TARGET: 'local',
        PUNI_TEST_LEASE_SCOPE: 'command',
        PUNI_TEST_SERVICES_FINGERPRINT: fingerprintOfLocal(['postgres']),
        PUNI_TEST_POSTGRES_URL: `postgres://postgres:${passwords.postgres}@127.0.0.1:${String(fakes.postgres)}/${lease ?? 'no lease'}`,
      });
    },
    cliCaseMs * 3,
  );

  test(
    '[p20] a nested run under the session scope a marked gate sets takes a database of its own',
    async () => {
      const scratch = makeScratchWithUp(['postgres']);
      const seen = join(scratch.root, 'seen');
      // The outer command records its database, then runs a nested services run as a gate part
      // would, under the scope session a marked gate gives its parts.
      const nested = [process.execPath, entrypoint, 'dash', 'ops', 'services', 'run', '--'];
      const script = [
        'echo "outer $PUNI_TEST_POSTGRES_URL" >> "$0"',
        'export PUNI_TEST_LEASE_SCOPE=session',
        'exec "$@" sh -c \'echo "inner $PUNI_TEST_POSTGRES_URL" >> "$0"\' "$0"',
      ].join('; ');
      const ran = await runPuni(
        scratch,
        ['run', '--', 'sh', '-c', script, seen, ...nested],
        variablesOf(scratch),
      );
      expect([ran.code, ran.stderr]).toEqual([0, '']);
      const databases = readFileSync(seen, 'utf8')
        .split('\n')
        .filter((line) => line !== '')
        .map((line) => [line.split(' ')[0], line.slice(line.lastIndexOf('/') + 1)]);
      const created = createdLeases(scratch);
      expect(created).toHaveLength(2);
      expect(databases).toEqual([
        ['outer', created[0]],
        ['inner', created[1]],
      ]);
      expect(worldAt(scratch.world).leases).toEqual([]);
    },
    cliCaseMs * 2,
  );

  test(
    "[p20] run returns the command's failure, and fails on a cleanup failure after success",
    async () => {
      const scratch = makeScratch({ containers: bothRunning(), leases: [], failDrops: true });
      writeLocalState(scratch, { postgres: fakes.postgres, keycloak: fakes.keycloak });
      for (const [code, exit] of [
        [3, 3],
        [0, 1],
      ] as const) {
        const ran = await runRecording(scratch, { exitCode: code });
        expect(ran.code).toBe(exit);
        const database = /puni_lease_[\da-f]{32}/u.exec(ran.stderr)?.[0] ?? 'no lease database';
        expect(createdLeases(scratch)).toContain(database);
        expect(ran.stderr).toContain(`the lease database ${database} could not be dropped`);
        expect(ran.stderr).toContain('puni dash ops services sweep');
      }
    },
    cliCaseMs * 2,
  );
});
