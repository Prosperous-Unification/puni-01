import { randomUUID } from 'node:crypto';
import { type } from 'arktype';
import { Client } from 'pg';
import { describeCause } from '@puni-monorepo/shared-failures';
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
  const container = `puni-test-${name}-${randomUUID()}`;
  removeWithThisProcess(container);
  const started = await runDocker([
    'run',
    '--detach',
    '--name',
    container,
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
