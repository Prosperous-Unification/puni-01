/**
 * A stub docker for the services tests, run as `bun services-docker.test-host.ts ARGS...` by a
 * `docker` on PATH. It keeps the containers and Postgres leases it pretends to run in the JSON
 * world at `$PUNI_STUB_DOCKER_WORLD`, and appends each argv it is given, as a JSON line, to
 * `$PUNI_STUB_DOCKER_LOG`. A container answers on the port the world gives its service, where the
 * test serves a fake of it.
 */
import { appendFileSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { PuniFixtureDockerExit } from './failures';
import type { PuniTestServicesCommands } from './contract';

export interface PuniFixtureContainer {
  readonly image: string;
  readonly running: boolean;
  /** none: the container has no Docker health check, so inspect reports no Health. */
  readonly health: 'starting' | 'healthy' | 'unhealthy' | 'none';
  readonly env: readonly string[];
  readonly labels: Readonly<Record<string, string>>;
  /** What docker stats prints as its memory use while it runs; a few MiB when not given. */
  readonly memory?: string | undefined;
  /** When it last started, as docker inspect prints it; the start of 2026 when not given. */
  readonly startedAt?: string | undefined;
}

export interface PuniFixtureWorld {
  /** The port on 127.0.0.1 each service's container publishes. */
  readonly ports: Readonly<Record<string, number>>;
  readonly containers: Readonly<Record<string, PuniFixtureContainer>>;
  readonly leases: readonly { readonly database: string; readonly comment: string | null }[];
  /** The application name of the psql session that holds the lease lock, if one does. */
  readonly hold?: string | undefined;
  /** Every DROP DATABASE fails, as a lease release that cannot reach the server would. */
  readonly failDrops?: boolean | undefined;
}

/** For a test of another command: any call of `puni dash ops services` is a fault of that test. */
export const unusedTestServicesCommands: PuniTestServicesCommands = {
  'dash ops services up': {
    name: 'dash ops services up',
    run: () => Promise.reject(new Error('this test runs no services command, so it runs no up')),
  },
  'dash ops services down': {
    name: 'dash ops services down',
    run: () => Promise.reject(new Error('this test runs no services command, so it runs no down')),
  },
  'dash ops services status': {
    name: 'dash ops services status',
    run: () =>
      Promise.reject(new Error('this test runs no services command, so it runs no status')),
  },
  'dash ops services env': {
    name: 'dash ops services env',
    run: () => Promise.reject(new Error('this test runs no services command, so it runs no env')),
  },
  'dash ops services run': {
    name: 'dash ops services run',
    run: () => Promise.reject(new Error('this test runs no services command, so it runs no run')),
  },
};

const serviceLabel = 'puni.services.service';

function variable(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === '') throw new Error(`the stub docker needs ${name}`);
  return value;
}

const worldAt = (path: string): PuniFixtureWorld =>
  JSON.parse(readFileSync(path, 'utf8')) as PuniFixtureWorld;

function writeWorld(path: string, world: PuniFixtureWorld): void {
  writeFileSync(`${path}.new`, JSON.stringify(world));
  renameSync(`${path}.new`, path);
}

/** The values of every `flag VALUE` in `args`. */
const valuesOf = (args: readonly string[], flag: string): string[] =>
  args.flatMap((arg, index) => (arg === flag ? [args[index + 1] ?? ''] : []));

/** Ends the stub docker as docker would: `message` on stderr and `code` as its exit code. */
function fail(message: string, code = 1): never {
  throw new PuniFixtureDockerExit({ details: { message, code } });
}

/** As docker ps: the running containers, every one with --all, that carry each label filtered. */
function list(world: PuniFixtureWorld, args: readonly string[]): void {
  const wanted = valuesOf(args, '--filter').map((filter) => filter.replace(/^label=/u, ''));
  const isAll = args.includes('--all');
  for (const [name, { labels, running }] of Object.entries(world.containers)) {
    const pairs = Object.entries(labels).map(([key, value]) => `${key}=${value}`);
    if ((isAll || running) && wanted.every((label) => pairs.includes(label)))
      process.stdout.write(`${name}\n`);
  }
}

/** As docker stats --no-stream: each running container's name and memory use. */
function stats(world: PuniFixtureWorld): void {
  for (const [name, { running, memory = '3.5MiB' }] of Object.entries(world.containers)) {
    if (running) process.stdout.write(`${name}\t${memory} / 31.2GiB\n`);
  }
}

function containerOf(world: PuniFixtureWorld, name: string): PuniFixtureContainer {
  return world.containers[name] ?? fail(`Error: No such object: ${name}`);
}

function inspect(world: PuniFixtureWorld, args: readonly string[]): void {
  const format = valuesOf(args, '--format')[0];
  const names = args
    .slice(1)
    .filter((arg, index, all) => arg !== '--format' && all[index - 1] !== '--format');
  if (format === undefined) {
    const described = names.map((name) => {
      const container = containerOf(world, name);
      return {
        Name: `/${name}`,
        Config: { Image: container.image, Env: container.env, Labels: container.labels },
        State: {
          Running: container.running,
          StartedAt: container.startedAt ?? '2026-01-01T00:00:00.000000000Z',
          Health: container.health === 'none' ? null : { Status: container.health },
        },
      };
    });
    process.stdout.write(JSON.stringify(described));
    return;
  }
  const container = containerOf(world, names[0] ?? '');
  const health = format.includes('Health') ? ` ${container.health}` : '';
  process.stdout.write(`${String(container.running)}${health}\n`);
}

function run(path: string, world: PuniFixtureWorld, args: readonly string[]): void {
  const name = valuesOf(args, '--name')[0] ?? fail('a run with no --name');
  if (name in world.containers) {
    fail(
      `docker: Error response from daemon: Conflict. The container name "/${name}" is already in use.`,
      125,
    );
  }
  const labels = Object.fromEntries(
    valuesOf(args, '--label').map((label) => label.split('=', 2) as [string, string]),
  );
  const image = args.find((arg) => arg.includes('@sha256:')) ?? fail('a run with no pinned image');
  const container = {
    image,
    running: true,
    health: 'healthy',
    env: valuesOf(args, '--env'),
    labels,
  } as const;
  writeWorld(path, { ...world, containers: { ...world.containers, [name]: container } });
  process.stdout.write(`${name}-id\n`);
}

function remove(path: string, world: PuniFixtureWorld, args: readonly string[]): void {
  const names = args.slice(1).filter((arg) => !arg.startsWith('--'));
  const containers = Object.fromEntries(
    Object.entries(world.containers).filter(([name]) => !names.includes(name)),
  );
  writeWorld(path, { ...world, containers });
}

/** Starts the stopped containers `args` names in place, as they were. */
function startContainers(path: string, world: PuniFixtureWorld, args: readonly string[]): void {
  const containers = { ...world.containers };
  for (const name of args.slice(1).filter((arg) => !arg.startsWith('--'))) {
    containers[name] = { ...containerOf(world, name), running: true };
  }
  writeWorld(path, { ...world, containers });
}

function port(world: PuniFixtureWorld, name: string): void {
  const service = containerOf(world, name).labels[serviceLabel] ?? '';
  const published = world.ports[service] ?? fail(`no port for ${service}`);
  process.stdout.write(`5432/tcp -> 127.0.0.1:${String(published)}\n`);
}

/** The text of `--command=` `statement` that the quoted value of `column = '...'` names. */
const quotedAfter = (statement: string, column: string): string =>
  new RegExp(`${column} = '([^']*)'`, 'u').exec(statement)?.[1] ?? '';

/** A lease take (CREATE DATABASE, then its comment) or renewal (the comment alone). */
function takeOrRenew(path: string, world: PuniFixtureWorld, statements: string): void {
  const commented = /COMMENT ON DATABASE (\w+) IS '((?:[^']|'')*)'/u.exec(statements);
  const [, database = '', quoted = ''] =
    commented ?? fail(`the stub docker read no comment in ${statements}`);
  const comment = quoted.replaceAll("''", "'");
  const isCreated = statements.includes(`CREATE DATABASE ${database}`);
  const known = world.leases.some((lease) => lease.database === database);
  if (isCreated === known) {
    fail(`ERROR:  database "${database}" ${known ? 'already exists' : 'does not exist'}`);
  }
  const others = world.leases.filter((lease) => lease.database !== database);
  writeWorld(path, { ...world, leases: [...others, { database, comment }] });
}

async function psql(path: string, world: PuniFixtureWorld, args: readonly string[]): Promise<void> {
  const application = valuesOf(args, '--env')
    .find((setting) => setting.startsWith('PGAPPNAME='))
    ?.slice('PGAPPNAME='.length);
  // exec, then its options with their values, then the container.
  let index = 1;
  while (args[index]?.startsWith('--') === true) index += 2;
  const container = args[index] ?? '';
  if (world.containers[container]?.running !== true) {
    fail(`Error response from daemon: container ${container} is not running`);
  }
  const statements = args.filter((arg) => arg.startsWith('--command=')).join('\n');
  if (statements.includes('pg_sleep')) {
    writeWorld(path, { ...world, hold: application });
    for (;;) {
      await Bun.sleep(50);
      const now = worldAt(path);
      if (!(container in now.containers)) fail('', 137);
      if (now.hold !== application)
        fail('FATAL:  terminating connection due to administrator command', 2);
    }
  }
  if (statements.includes('pg_locks')) {
    process.stdout.write(
      world.hold === quotedAfter(statements, 'application_name') ? 't\n' : 'f\n',
    );
  } else if (statements.includes("LIKE 'puni-lease-hold-%'")) {
    // No hold of an earlier removal is left in the stub's Postgres.
    process.stdout.write('[]\n');
  } else if (statements.includes('json_agg')) {
    process.stdout.write(`${JSON.stringify(world.leases)}\n`);
  } else if (statements.includes('CREATE DATABASE') || statements.includes('COMMENT ON DATABASE')) {
    takeOrRenew(path, world, statements);
  } else if (statements.includes('DROP DATABASE')) {
    if (world.failDrops === true) fail('ERROR:  the stub Postgres drops no database', 1);
    const database = /DROP DATABASE IF EXISTS (\w+)/u.exec(statements)?.[1];
    writeWorld(path, {
      ...world,
      leases: world.leases.filter((lease) => lease.database !== database),
    });
  } else if (statements.includes('pg_terminate_backend')) {
    const ended = quotedAfter(statements, 'application_name');
    if (world.hold === ended) writeWorld(path, { ...world, hold: undefined });
  } else {
    fail(`the stub docker knows no such psql: ${statements}`);
  }
}

async function main(args: readonly string[]): Promise<void> {
  const path = variable('PUNI_STUB_DOCKER_WORLD');
  appendFileSync(variable('PUNI_STUB_DOCKER_LOG'), `${JSON.stringify(args)}\n`);
  const world = worldAt(path);
  const command = args[0] ?? '';
  switch (command) {
    case 'ps':
      list(world, args);
      return;
    case 'inspect':
      inspect(world, args);
      return;
    case 'run':
      run(path, world, args);
      return;
    case 'rm':
      remove(path, world, args);
      return;
    case 'start':
      startContainers(path, world, args);
      return;
    case 'port':
      port(world, args[1] ?? '');
      return;
    case 'stats':
      stats(world);
      return;
    case 'exec':
      await psql(path, world, args);
      return;
    default:
      fail(`the stub docker knows no ${command === '' ? 'command' : command}`, 2);
  }
}

if (import.meta.main) {
  try {
    await main(process.argv.slice(2));
  } catch (error) {
    if (!(error instanceof PuniFixtureDockerExit)) throw error;
    const { message, code } = error.details;
    if (message !== '') process.stderr.write(`${message}\n`);
    process.exitCode = code;
  }
}
