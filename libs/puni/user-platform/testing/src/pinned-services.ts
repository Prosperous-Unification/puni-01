import { randomUUID } from 'node:crypto';
import { readFile, readlink } from 'node:fs/promises';
import { type } from 'arktype';
import { Client } from 'pg';
import { describeCause, errnoOf } from '@puni-monorepo/shared-failures';
import { PuniDockerMissing, PuniPinnedServiceRefused, PuniTestServiceNotStarted } from './failures';
import { serviceVariables } from './local-hosts';

type PuniTestService = keyof typeof serviceVariables;

const workflowPath = '.github/workflows/ci.yml';
const service = type({
  image: type(/@sha256:[\da-f]{64}$/u).describe('an image pinned by its digest'),
  'command?': 'string',
  env: 'Record<string, string>',
  ports: 'string[] == 1',
  options: 'string',
});
const integrationWorkflow = type({
  jobs: {
    integration: {
      services: { postgres: service, keycloak: service },
      env: { PUNI_TEST_POSTGRES_URL: 'string', PUNI_TEST_KEYCLOAK_URL: 'string' },
    },
  },
});

/** The words of a command line, where double quotes keep spaces and a backslash is itself. */
function wordsOf(line: string): readonly string[] {
  return [...line.matchAll(/"([^"]*)"|(\S+)/gu)].map(([, quoted, plain]) => quoted ?? plain ?? '');
}

/** How CI's integration job runs `name` and is told of it, with `secret` for its run id. */
export async function pinnedServiceOf(name: PuniTestService, secret: string) {
  const path = new URL(`../../../../../${workflowPath}`, import.meta.url);
  const text = (await Bun.file(path).text()).replaceAll('${{ github.run_id }}', secret);
  const workflow = integrationWorkflow(Bun.YAML.parse(text));
  if (workflow instanceof type.errors) {
    const problems = [...workflow].map(({ message }) => message);
    throw new PuniPinnedServiceRefused({ details: { path: workflowPath, problems } });
  }
  const { services, env } = workflow.jobs.integration;
  const { image, command = '', env: settings, ports, options } = services[name];
  return {
    image,
    options: wordsOf(options),
    command: wordsOf(command),
    settings: Object.entries(settings).map(([setting, value]) => `${setting}=${value}`),
    containerPort: ports[0]?.split(':').at(-1) ?? '',
    url: new URL(env[serviceVariables[name]]),
  };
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

/** On each container started here: the process it was started for. */
export const ownerLabel = 'puni.test-process';

/** The id of a process and when it started, which no other process has until the machine restarts. */
async function readProcess(id: string): Promise<string | undefined> {
  try {
    const stat = await readFile(`/proc/${id}/stat`, 'utf8');
    // After the name in parentheses, which may itself hold spaces, the start is the 20th field.
    const started = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19] ?? '';
    return `${stat.split(' ', 1)[0] ?? ''} ${started}`;
  } catch (cause) {
    if (['ENOENT', 'ESRCH'].includes(errnoOf(cause) ?? '')) return undefined;
    throw cause;
  }
}

/** What a process id and its start time are told by: this start of the machine, and the namespace. */
async function readProcessScope(): Promise<string> {
  const boot = await readFile('/proc/sys/kernel/random/boot_id', 'utf8');
  return `${boot.trim()} ${await readlink('/proc/self/ns/pid')}`;
}

export async function readOwner(): Promise<string> {
  return `${await readProcessScope()} ${(await readProcess('self')) ?? ''}`;
}

/** Whether `owner` is a process that could be seen here if it still ran, and is not. */
export async function isOwnerGone(owner: string): Promise<boolean> {
  const scope = `${await readProcessScope()} `;
  if (!owner.startsWith(scope)) return false;
  const started = owner.slice(scope.length);
  const id = /^(\d+) \d+$/u.exec(started)?.[1];
  return id !== undefined && (await readProcess(id)) !== started;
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
