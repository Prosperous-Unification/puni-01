import { randomUUID } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  PuniRemoteFixtureLeft,
  PuniRemoteFixtureNotStarted,
  PuniRemoteFixtureUnprivileged,
} from './failures';

/**
 * A temporary Docker host reached over SSH, for the integration cases that prove remote operation
 * with no owner infrastructure: Docker-in-Docker with an SSH server, published on a loopback port
 * of this machine. Its containers publish on its own loopback, as a remote's do. Every case that
 * starts one runs alone, since it holds about 1.5 GB with both services inside.
 */
export interface PuniFixtureRemoteHost {
  /** The reserved name ssh reaches it by, in the scratch SSH configuration only. */
  readonly alias: string;
  /** `ssh://` and {@link alias}, for DOCKER_HOST. */
  readonly dockerHost: string;
  /**
   * This process's environment with DOCKER_HOST naming the fixture, and PATH starting with the
   * scratch `ssh`, which adds `-F` with the scratch configuration: Docker's SSH transport runs the
   * ssh on PATH, and the owner's own configuration is never read.
   */
  readonly environment: Readonly<Record<string, string>>;
  /** The scratch directory with its key pairs, known host, SSH configuration and `ssh`. */
  readonly directory: string;
  /** The fixture's container on this machine's Docker. */
  readonly container: string;
  /** The fixture's image, built here and never pushed. */
  readonly image: string;
  /** Removes the container with everything inside it, the image and the scratch directory. */
  remove(): Promise<void>;
  [Symbol.asyncDispose](): Promise<void>;
}

/** What docker answered. */
export interface PuniFixtureDockerAnswer {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

/** How {@link startRemoteFixture} reaches this machine's Docker; a unit case gives a fake. */
export interface PuniFixtureRemoteHostOptions {
  readonly runDocker?: (args: readonly string[]) => Promise<PuniFixtureDockerAnswer>;
}

type PuniRunDocker = NonNullable<PuniFixtureRemoteHostOptions['runDocker']>;

const fixtureAlias = 'fixture.test';
const imageDirectory = new URL('./remote-fixture/', import.meta.url).pathname;
const startLimitMs = 120_000;

function requiredCommand(name: string): string {
  const found = Bun.which(name);
  if (found === null) {
    throw new PuniRemoteFixtureNotStarted({ details: { reason: `no ${name} is on PATH` } });
  }
  return found;
}

async function runDocker(args: readonly string[]): Promise<PuniFixtureDockerAnswer> {
  const child = Bun.spawn([requiredCommand('docker'), ...args], { stdout: 'pipe', stderr: 'pipe' });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { exitCode, stdout: stdout.trim(), stderr: stderr.trim() };
}

/** What `args` printed; an exit code other than 0 is a start that failed, as `what` says. */
async function requireDocker(docker: PuniRunDocker, args: readonly string[], what: string) {
  const answer = await docker(args);
  if (answer.exitCode !== 0) {
    throw new PuniRemoteFixtureNotStarted({ details: { reason: `${what}: ${answer.stderr}` } });
  }
  return answer.stdout;
}

/** Removes `container`, `image` and `directory` once this process is gone, however it ended. */
function removeWithThisProcess(container: string, image: string, directory: string) {
  const script =
    'cat > /dev/null; docker rm --force --volumes "$0"; docker image rm "$1"; rm -rf -- "$2"';
  const helper = Bun.spawn(['sh', '-c', script, container, image, directory], {
    stdin: 'pipe',
    stdout: 'ignore',
    stderr: 'ignore',
    detached: true,
  });
  helper.unref();
  return helper;
}

/** Writes an ed25519 key pair at `key` and `key.pub`. */
function writeKeyPair(key: string): void {
  const argv = [requiredCommand('ssh-keygen'), '-q', '-t', 'ed25519', '-N', '', '-C', fixtureAlias];
  const made = Bun.spawnSync([...argv, '-f', key], { stdout: 'pipe', stderr: 'pipe' });
  if (made.exitCode !== 0) {
    const reason = `ssh-keygen made no key pair: ${made.stderr.toString().trim()}`;
    throw new PuniRemoteFixtureNotStarted({ details: { reason } });
  }
}

/** The SSH configuration naming only the fixture, pinned to its host key. */
function sshConfigurationOf(directory: string, port: string): string {
  return [
    `Host ${fixtureAlias}`,
    '  HostName 127.0.0.1',
    `  Port ${port}`,
    '  User root',
    `  IdentityFile ${join(directory, 'key')}`,
    '  IdentitiesOnly yes',
    `  UserKnownHostsFile ${join(directory, 'known_hosts')}`,
    '  GlobalKnownHostsFile /dev/null',
    `  HostKeyAlias ${fixtureAlias}`,
    '  StrictHostKeyChecking yes',
    '  BatchMode yes',
    '',
  ].join('\n');
}

/** A Bun TypeScript `ssh` that adds `-F configuration` to what it is given. */
function sshEntryPointOf(ssh: string, configuration: string): string {
  return [
    `#!${process.execPath}`,
    `const argv = [${JSON.stringify(ssh)}, '-F', ${JSON.stringify(configuration)}, ...process.argv.slice(2)];`,
    "const done = Bun.spawnSync(argv, { stdio: ['inherit', 'inherit', 'inherit'] });",
    'process.exit(done.exitCode ?? 1);',
    '',
  ].join('\n');
}

/** Writes the client's and the host's key pairs into `directory`. */
function writeKeyPairs(directory: string): void {
  writeKeyPair(join(directory, 'key'));
  writeKeyPair(join(directory, 'host_key'));
}

/** Writes the known host, configuration and `ssh` into `directory`; returns the `bin` holding it. */
function writeSshEntryPoint(directory: string, port: string): string {
  const ssh = requiredCommand('ssh');
  const hostKey = readFileSync(join(directory, 'host_key.pub'), 'utf8').split(' ').slice(0, 2);
  writeFileSync(join(directory, 'known_hosts'), `${fixtureAlias} ${hostKey.join(' ')}\n`);
  const configuration = join(directory, 'ssh_config');
  writeFileSync(configuration, sshConfigurationOf(directory, port));
  const bin = join(directory, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'ssh'), sshEntryPointOf(ssh, configuration));
  chmodSync(join(bin, 'ssh'), 0o755);
  return bin;
}

/** This process's environment, with Docker reaching the fixture through the scratch `ssh`. */
function environmentOf(bin: string): Record<string, string> {
  const environment: Record<string, string> = {};
  const reachesAnotherDocker = ['DOCKER_CONTEXT', 'DOCKER_TLS_VERIFY', 'DOCKER_CERT_PATH'];
  for (const [name, value] of Object.entries(process.env)) {
    if (value !== undefined && !reachesAnotherDocker.includes(name)) environment[name] = value;
  }
  const path = process.env['PATH'];
  environment['PATH'] = path === undefined || path === '' ? bin : `${bin}:${path}`;
  environment['DOCKER_HOST'] = `ssh://${fixtureAlias}`;
  return environment;
}

async function requirePrivilege(docker: PuniRunDocker, image: string): Promise<void> {
  const tried = await docker(['run', '--rm', '--privileged', '--entrypoint', 'true', image]);
  if (tried.exitCode !== 0) {
    const reason = `this Docker refused a privileged container: ${tried.stderr}`;
    throw new PuniRemoteFixtureUnprivileged({ details: { reason } });
  }
}

/** Creates the container stopped, so the keys are in it before sshd reads them. */
async function createContainer(docker: PuniRunDocker, container: string, image: string) {
  const created = await docker([
    'create',
    '--privileged',
    '--name',
    container,
    '--publish',
    '127.0.0.1::22',
    image,
  ]);
  if (created.exitCode !== 0) {
    const reason = `this Docker refused to create it: ${created.stderr}`;
    throw new PuniRemoteFixtureUnprivileged({ details: { reason } });
  }
}

/** Waits until Docker answers over SSH, as the cases reach it. */
async function waitUntilAnswering(
  docker: PuniRunDocker,
  container: string,
  environment: Record<string, string>,
): Promise<void> {
  const deadline = performance.now() + startLimitMs;
  let reason = 'Docker never answered over SSH';
  while (performance.now() < deadline) {
    const format = ['inspect', '--format', '{{.State.Status}}', container];
    const state = await requireDocker(docker, format, `docker cannot inspect ${container}`);
    if (state !== 'running') {
      const logs = await docker(['logs', '--tail', '20', container]);
      const said = `it is ${state}:\n${logs.stdout}\n${logs.stderr}`;
      throw new PuniRemoteFixtureNotStarted({ details: { reason: said } });
    }
    const probe = Bun.spawn(['docker', 'version', '--format', '{{.Server.Version}}'], {
      env: environment,
      stdout: 'ignore',
      stderr: 'pipe',
    });
    const [stderr, exitCode] = await Promise.all([new Response(probe.stderr).text(), probe.exited]);
    if (exitCode === 0) return;
    reason = stderr.trim();
    await Bun.sleep(250);
  }
  throw new PuniRemoteFixtureNotStarted({ details: { reason } });
}

async function confirmRemoved(
  docker: PuniRunDocker,
  { container, image, directory }: Pick<PuniFixtureRemoteHost, 'container' | 'image' | 'directory'>,
): Promise<void> {
  const left: string[] = [];
  if ((await docker(['container', 'inspect', container])).exitCode === 0) {
    left.push(`the container ${container}`);
  }
  if ((await docker(['image', 'inspect', image])).exitCode === 0) left.push(`the image ${image}`);
  if (await Bun.file(join(directory, 'key')).exists()) left.push(`the key in ${directory}`);
  if (left.length > 0) throw new PuniRemoteFixtureLeft({ details: { left: left.join(', ') } });
}

/**
 * Starts a {@link PuniFixtureRemoteHost}: builds its image, starts it privileged with fresh key
 * pairs and sshd, and waits until Docker answers over SSH. What it made is removed if it fails to
 * start, when {@link PuniFixtureRemoteHost.remove} is called, or when this process ends, however.
 */
export async function startRemoteFixture(
  options: PuniFixtureRemoteHostOptions = {},
): Promise<PuniFixtureRemoteHost> {
  const docker = options.runDocker ?? runDocker;
  const image = `puni-remote-fixture:${randomUUID()}`;
  const container = `puni-remote-fixture-${randomUUID()}`;
  const directory = mkdtempSync(join(tmpdir(), 'puni-remote-fixture-'));
  const helper = removeWithThisProcess(container, image, directory);
  const removeAll = async () => {
    await docker(['rm', '--force', '--volumes', container]);
    await docker(['image', 'rm', image]);
    rmSync(directory, { recursive: true, force: true });
    void helper.stdin.end();
    await helper.exited;
    await confirmRemoved(docker, { container, image, directory });
  };
  try {
    const containerfile = join(imageDirectory, 'Containerfile');
    const build = ['build', '--quiet', '--file', containerfile, '--tag', image, imageDirectory];
    await requireDocker(docker, build, `docker built no image from ${containerfile}`);
    await requirePrivilege(docker, image);
    await createContainer(docker, container, image);
    writeKeyPairs(directory);
    const copies = [
      [join(directory, 'key.pub'), '/root/.ssh/authorized_keys'],
      [join(directory, 'host_key'), '/etc/ssh/ssh_host_ed25519_key'],
    ] as const;
    for (const [from, to] of copies) {
      await requireDocker(docker, ['cp', from, `${container}:${to}`], `docker copied no ${to}`);
    }
    await requireDocker(docker, ['start', container], `docker did not start ${container}`);
    const published = await requireDocker(
      docker,
      ['port', container, '22'],
      'docker named no published port for SSH',
    );
    const port = published.split('\n')[0]?.split(':').at(-1) ?? '';
    const bin = writeSshEntryPoint(directory, port);
    // docker cp keeps this user's ids, and sshd reads no key that another user owns.
    const own = ['exec', container, 'chown', 'root:root', ...copies.map(([, to]) => to)];
    await requireDocker(docker, own, 'the keys were not given to root');
    await requireDocker(docker, ['exec', container, '/usr/sbin/sshd'], 'sshd did not start');
    const environment = environmentOf(bin);
    await waitUntilAnswering(docker, container, environment);
    return {
      alias: fixtureAlias,
      dockerHost: `ssh://${fixtureAlias}`,
      environment,
      directory,
      container,
      image,
      remove: removeAll,
      [Symbol.asyncDispose]: removeAll,
    };
  } catch (cause) {
    try {
      await removeAll();
    } catch (left) {
      const message = 'the remote fixture did not start, nor was it removed';
      throw new AggregateError([cause, left], message, { cause: left });
    }
    throw cause;
  }
}
