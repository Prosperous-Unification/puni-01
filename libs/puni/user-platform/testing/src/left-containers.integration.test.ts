import { describe, expect, onTestFinished, test } from 'bun:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { Readable } from 'node:stream';

/** Above what `bun test` gives, for the pull of the image and three starts. */
const startTimeoutMs = 600_000;
const servicesPath = new URL('./pinned-services.ts', import.meta.url).pathname;

async function loadServices() {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  return import('./pinned-services');
}

async function docker(...args: readonly string[]): Promise<string> {
  const child = Bun.spawn(['docker', ...args], { stdout: 'pipe', stderr: 'pipe' });
  const [stdout, stderr] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  assert.equal(await child.exited, 0, stderr);
  return stdout.trim();
}

/** The next start removes a killed process's container too, and may not have finished. */
const removedElsewhere =
  /^Error(?: response from daemon)?: (?:No such container|removal of container \S+ is already in progress)/u;

async function removeContainer(name: string): Promise<void> {
  const child = Bun.spawn(['docker', 'rm', '--force', '--volumes', name], {
    stdout: 'ignore',
    stderr: 'pipe',
  });
  const [stderr, exitCode] = await Promise.all([new Response(child.stderr).text(), child.exited]);
  assert.ok(exitCode === 0 || removedElsewhere.test(stderr.trim()), stderr);
}

const listNames = async () =>
  (await docker('ps', '--all', '--format', '{{.Names}}')).split('\n').filter((name) => name !== '');

/** A process of its own that starts PostgreSQL and then idles, with its container and helper. */
async function startProcess() {
  const script = `
const { startUnnamedService } = await import(${JSON.stringify(servicesPath)});
await startUnnamedService('postgres');
console.log('started');
setInterval(() => undefined, 1_000);
`;
  const child = Bun.spawn([process.execPath, '-e', script], {
    env: { ...process.env, PUNI_TEST_POSTGRES_URL: undefined },
    stdout: 'pipe',
    stderr: 'inherit',
  });
  onTestFinished(async () => {
    child.kill('SIGKILL');
    await child.exited;
  });
  const lines = createInterface({ input: Readable.from(child.stdout) });
  const [line] = await Promise.race([
    once(lines, 'line'),
    child.exited.then((code) => [`it ended with ${String(code)}`]),
  ]);
  assert.equal(line, 'started');
  const { ownerLabel } = await loadServices();
  const format = `{{.Names}} {{.Label "${ownerLabel}"}}`;
  const started = (await docker('ps', '--format', format)).split('\n');
  const own = started.find((each) => each.split(' ').at(-2) === String(child.pid));
  const container = own?.split(' ')[0];
  assert.ok(container, `no container is labelled with the process: ${started.join(', ')}`);
  return { child, container };
}

/** The process that removes `container` when the one that started it ends. */
async function findHelper(container: string): Promise<number> {
  for await (const path of new Bun.Glob('[0-9]*/cmdline').scan({ cwd: '/proc' })) {
    // Another process may have ended since it was listed.
    const command = await Bun.file(`/proc/${path}`)
      .text()
      .catch(() => '');
    const words = command.split('\0');
    if (words[0] === 'sh' && words.includes(container)) return Number.parseInt(path, 10);
  }
  throw new Error(`no helper is there for ${container}`);
}

describe('[p10] the next start of a service', () => {
  test(
    'removes the container of a process killed with its helper, and no other',
    async () => {
      const { ownerLabel, pinnedServiceOf, readOwner } = await loadServices();
      const killed = await startProcess();
      const living = await startProcess();
      onTestFinished(() => removeContainer(killed.container));

      const { image } = await pinnedServiceOf('postgres', 'generated');
      const owner = (await readOwner()).split(' ');
      const others = [
        [],
        ['--label', `${ownerLabel}=${[randomUUID(), ...owner.slice(1, 3), '1'].join(' ')}`],
      ].map((label) => ({ label, name: `puni-test-other-${randomUUID()}` }));
      for (const { label, name } of others) {
        await docker('create', '--name', name, ...label, image);
        onTestFinished(() => docker('rm', '--force', '--volumes', name).then(() => undefined));
      }

      process.kill(await findHelper(killed.container), 'SIGKILL');
      killed.child.kill('SIGKILL');
      await killed.child.exited;

      const next = await startProcess();
      const names = await listNames();
      expect(names).not.toContain(killed.container);
      const kept = [living.container, next.container, ...others.map((other) => other.name)];
      expect(kept.filter((name) => !names.includes(name))).toEqual([]);
    },
    startTimeoutMs,
  );
});
