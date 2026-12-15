import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, readlinkSync } from 'node:fs';
import { Client } from 'pg';
import { describeCause } from '@puni-monorepo/shared-failures';
import {
  isProcessOwnerGone,
  ownerLabel,
  type PuniTestService,
  readPinnedService,
  readProcessOwner,
  serviceVariables,
} from '@puni-monorepo/shared-test-services';
import { PuniDockerMissing, PuniTestServiceNotStarted } from './failures';

export { ownerLabel } from '@puni-monorepo/shared-test-services';

/** The files of this machine, which the pins and owners are read through. */
const files = {
  exists: (path: string) => existsSync(path),
  readText: (path: string) => readFileSync(path, 'utf8'),
  readLink: (path: string) => readlinkSync(path),
};
const checkoutRoot = new URL('../../../../../', import.meta.url).pathname;

/** How CI's integration job runs `name` and is told of it, with `secret` for its run id. */
// eslint-disable-next-line @typescript-eslint/require-await -- a refusal rejects, as before the pins were read in one place
export async function pinnedServiceOf(name: PuniTestService, secret: string) {
  return readPinnedService(files, checkoutRoot, name, secret);
}

async function runDocker(args: readonly string[]) {
  const child = Bun.spawn(['docker', ...args], { stdout: 'pipe', stderr: 'pipe' });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { exitCode, stdout: stdout.trim(), stderr: stderr.trim() };
}

async function requireDocker(name: PuniTestService): Promise<void> {
  const refuse = (reason: string): never => {
    const variable = serviceVariables[name];
    throw new PuniDockerMissing({ details: { service: name, variable, reason } });
  };
  const path = process.env['PATH'] ?? '';
  if (Bun.which('docker', { PATH: path }) === null) refuse('no docker is on PATH');
  const version = await runDocker(['version', '--format', '{{.Server.Version}}']);
  if (version.exitCode !== 0) refuse(`its daemon does not answer (${version.stderr})`);
}

// eslint-disable-next-line @typescript-eslint/require-await -- as above
export async function readOwner(): Promise<string> {
  return readProcessOwner(files);
}

/** Whether `owner` is a process that could be seen here if it still ran, and is not. */
// eslint-disable-next-line @typescript-eslint/require-await -- as above
export async function isOwnerGone(owner: string): Promise<boolean> {
  return isProcessOwnerGone(owner, files);
}

/** Another start may be removing the same container, or have done so. */
const removedElsewhere =
  /^Error(?: response from daemon)?: (?:No such container|removal of container \S+ is already in progress)/u;

/** Removes the containers of processes that ended together with the helper below, or before it. */
async function removeLeftContainers(name: PuniTestService): Promise<void> {
  const refuse = (reason: string): never => {
    throw new PuniTestServiceNotStarted({ details: { service: name, reason } });
  };
  const format = `{{.ID}} {{.Label "${ownerLabel}"}}`;
  const filter = `label=${ownerLabel}`;
  const listed = await runDocker([
    'ps',
    '--all',
    '--no-trunc',
    '--filter',
    filter,
    '--format',
    format,
  ]);
  if (listed.exitCode !== 0) refuse(listed.stderr);
  for (const line of listed.stdout.split('\n').filter((each) => each !== '')) {
    const [container = ''] = line.split(' ', 1);
    if (!(await isOwnerGone(line.slice(container.length + 1)))) continue;
    const { exitCode, stderr } = await runDocker(['rm', '--force', '--volumes', container]);
    if (exitCode !== 0 && !removedElsewhere.test(stderr)) refuse(stderr);
  }
}

/** Removes the container once this process is gone, however it ended. */
function removeWithThisProcess(container: string): void {
  const script = 'cat > /dev/null; docker rm --force --volumes "$0"';
  Bun.spawn(['sh', '-c', script, container], {
    stdin: 'pipe',
    stdout: 'ignore',
    stderr: 'ignore',
    detached: true,
  }).unref();
}

/** Asks from outside: PostgreSQL's health check already passes while it still sets itself up. */
const askOnce: Record<PuniTestService, (url: URL) => Promise<void>> = {
  async postgres(url) {
    const client = new Client({ connectionString: url.href });
    await client.connect();
    await client.end();
  },
  async keycloak(url) {
    const response = await fetch(new URL('/realms/master', url.origin));
    if (!response.ok) throw new Error(`it answers ${String(response.status)}`);
  },
};

const startLimitMs = 120_000;

async function waitUntilReady(name: PuniTestService, container: string, url: URL): Promise<void> {
  const deadline = performance.now() + startLimitMs;
  let reason = 'it never became healthy';
  while (performance.now() < deadline) {
    const format = '{{.State.Status}} {{.State.Health.Status}}';
    const state = (await runDocker(['inspect', '--format', format, container])).stdout;
    if (state === 'running healthy') {
      try {
        await askOnce[name](url);
        return;
      } catch (cause) {
        reason = describeCause(cause);
      }
    } else if (state !== 'running starting' && state !== 'created starting') {
      reason = `it is ${state}`;
      break;
    }
    await Bun.sleep(250);
  }
  const { stdout, stderr } = await runDocker(['logs', '--tail', '20', container]);
  const details = { service: name, reason: `${reason}\n${stdout}\n${stderr}` };
  throw new PuniTestServiceNotStarted({ details });
}

async function startService(name: PuniTestService): Promise<void> {
  await requireDocker(name);
  const pinned = await pinnedServiceOf(name, randomUUID());
  await removeLeftContainers(name);
  const container = `puni-test-${name}-${randomUUID()}`;
  removeWithThisProcess(container);
  const started = await runDocker([
    'run',
    '--detach',
    '--name',
    container,
    '--label',
    `${ownerLabel}=${await readOwner()}`,
    '--publish',
    `127.0.0.1::${pinned.containerPort}`,
    ...pinned.settings.flatMap((setting) => ['--env', setting]),
    ...pinned.options,
    pinned.image,
    ...pinned.command,
  ]);
  if (started.exitCode !== 0) {
    throw new PuniTestServiceNotStarted({ details: { service: name, reason: started.stderr } });
  }
  const published = await runDocker(['port', container, pinned.containerPort]);
  const { url } = pinned;
  url.port = published.stdout.split(':').at(-1) ?? '';
  await waitUntilReady(name, container, url);
  process.env[serviceVariables[name]] = url.href;
}

const starting = new Map<PuniTestService, Promise<void>>();

/**
 * Starts the service where its variable is not set, as CI's integration job does and once for this
 * process, and then sets the variable, so that a program the test starts finds it too.
 */
export async function startUnnamedService(name: PuniTestService): Promise<void> {
  const url = process.env[serviceVariables[name]];
  if (url !== undefined && url !== '') return;
  const start = starting.get(name) ?? startService(name);
  starting.set(name, start);
  try {
    await start;
  } catch (cause) {
    starting.delete(name);
    throw cause;
  }
}
