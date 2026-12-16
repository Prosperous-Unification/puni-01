import { expect, onTestFinished, test } from 'bun:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PuniFileSystem, PuniProcessOutcome } from '@puni-monorepo/shared-ports';
import { createMemoryHost } from '@puni-monorepo/shared-testing';
import type { PuniHostMemoryResource } from './contract';
import { createTestVms } from './test-vms.resource';

/** The host-memory resource and its test host, loaded when a test runs. */
async function loadHostMemory() {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const resource = await import('./host-memory.resource');
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const testHost = await import('./host-memory.test-host');
  return { ...resource, ...testHost };
}

const cache = '/cache/puni/test-vms';
const checksum = 'a'.repeat(64);
const gib = 1024 * 1024;

/** A host with an ansible tree, a cached base image and the VMs' key, as `up` needs them. */
async function hostWith(extra: Readonly<Record<string, string>>) {
  const { processTree } = await loadHostMemory();
  return createMemoryHost({
    ...processTree([5151]),
    '/a/versions.json': JSON.stringify({
      testImage: { url: 'https://example.test/base.img', checksum: `sha256:${checksum}` },
    }),
    '/a/tests/vm/Containerfile': 'FROM scratch\n',
    [`${cache}/base.img`]: 'image',
    [`${cache}/id_ed25519`]: 'key',
    [`${cache}/id_ed25519.pub`]: 'ssh-ed25519 AAAAk puni-test-vm',
    ...extra,
  });
}

/** Test VMs on `fileSystem` whose every program answers as a working host's would. */
function testVmsOn(fileSystem: PuniFileSystem, hostMemory: PuniHostMemoryResource) {
  const ran: string[] = [];
  const answer = (argv: readonly string[]): PuniProcessOutcome => {
    ran.push(argv.join(' '));
    const said = (stdout: string) => ({ kind: 'exited', exitCode: 0, stdout, stderr: '' }) as const;
    if (argv[0] === 'sha256sum') return said(`${checksum}  ${argv.at(-1) ?? ''}\n`);
    if (argv.includes('/etc/ssh/ssh_host_ed25519_key.pub')) return said('ssh-ed25519 AAAAh root\n');
    return said('');
  };
  const vms = createTestVms({
    processRunner: {
      run: answer,
      runAwaited: (argv) => Promise.resolve(answer(argv)),
      runAttached: () => ({ kind: 'unstarted', reason: 'not here' }),
    },
    fileSystem,
    ambientEnvironment: { variables: () => ({ XDG_CACHE_HOME: '/cache' }) },
    hostMemory,
  });
  return { vms, ran };
}

const failureOf = (work: Promise<unknown>) =>
  work.then(
    () => undefined,
    (error: unknown) => error,
  );

const adaptersSource = new URL(
  '../../../shared/adapters/src/node-file-system.repository.ts',
  import.meta.url,
).pathname;
const hostMemorySource = new URL('./host-memory.resource.ts', import.meta.url).pathname;
const testVmsSource = new URL('./test-vms.resource.ts', import.meta.url).pathname;

// One `vm up` in its own process, on this machine's files but for /proc/meminfo, which is the
// scratch meminfo. Its container start writes a marker, waits for `release`, then takes the VM's
// memory from that meminfo, as a VM does once it runs. It reports how its start ended.
const starter = `
import { existsSync, renameSync, writeFileSync } from 'node:fs';
import { createNodeFileSystem } from ${JSON.stringify(adaptersSource)};
import { createHostMemory } from ${JSON.stringify(hostMemorySource)};
import { createTestVms } from ${JSON.stringify(testVmsSource)};
const [scratch, name, release] = process.argv.slice(2);
const real = createNodeFileSystem();
const meminfo = scratch + '/meminfo';
const redirected = (path) => (path === '/proc/meminfo' ? meminfo : path);
const fileSystem = {
  ...real,
  exists: (path) => real.exists(redirected(path)),
  readText: (path) => real.readText(redirected(path)),
};
const ambientEnvironment = { variables: () => ({ XDG_CACHE_HOME: scratch + '/cache' }) };
const hostState = { directory: () => scratch + '/state/puni' };
const timers = {
  after: (ms, call) => { const timeout = setTimeout(call, ms); return { stop: () => clearTimeout(timeout) }; },
  every: (ms, call) => { const interval = setInterval(call, ms); return { stop: () => clearInterval(interval) }; },
};
const hostMemory = createHostMemory({ fileSystem, hostState, clock: { now: () => new Date() }, timers });
const said = (stdout) => ({ kind: 'exited', exitCode: 0, stdout, stderr: '' });
const answer = (argv) => {
  if (argv.includes('cloud-localds')) writeFileSync(scratch + '/' + name + '.prepared', '');
  if (argv[0] === 'sha256sum') return said(${JSON.stringify(checksum)} + '  x\\n');
  if (argv.includes('--detach')) {
    writeFileSync(scratch + '/' + name + '.running', '');
    while (!existsSync(release)) Bun.sleepSync(10);
    writeFileSync(meminfo, 'MemAvailable:   ' + String(${String(gib)}) + ' kB\\n');
  }
  if (argv.includes('/etc/ssh/ssh_host_ed25519_key.pub')) return said('ssh-ed25519 AAAAh root\\n');
  return said('');
};
const vms = createTestVms({
  processRunner: { run: answer, runAwaited: async (argv) => answer(argv), runAttached: () => ({ kind: 'unstarted', reason: 'not here' }) },
  fileSystem,
  ambientEnvironment,
  hostMemory,
});
let ended;
try {
  await vms.up(scratch + '/ansible', name, 2201);
  ended = { started: true };
} catch (error) {
  ended = { started: false, said: String(error) };
}
writeFileSync(scratch + '/' + name + '.writing', JSON.stringify(ended));
renameSync(scratch + '/' + name + '.writing', scratch + '/' + name + '.ended');
`;

/** A scratch machine for spawned starts: its meminfo, ansible tree, cached image and key. */
async function scratchMachine(freeKiB: number): Promise<string> {
  const { meminfoOf } = await loadHostMemory();
  const scratch = mkdtempSync(join(tmpdir(), 'puni-host-memory-'));
  onTestFinished(() => {
    rmSync(scratch, { recursive: true, force: true });
  });
  writeFileSync(join(scratch, 'meminfo'), meminfoOf(freeKiB));
  mkdirSync(join(scratch, 'ansible', 'tests', 'vm'), { recursive: true });
  writeFileSync(
    join(scratch, 'ansible', 'versions.json'),
    JSON.stringify({
      testImage: { url: 'https://example.test/base.img', checksum: `sha256:${checksum}` },
    }),
  );
  writeFileSync(join(scratch, 'ansible', 'tests', 'vm', 'Containerfile'), 'FROM scratch\n');
  const vms = join(scratch, 'cache', 'puni', 'test-vms');
  mkdirSync(vms, { recursive: true });
  writeFileSync(join(vms, 'base.img'), 'image');
  writeFileSync(join(vms, 'id_ed25519'), 'key');
  writeFileSync(join(vms, 'id_ed25519.pub'), 'ssh-ed25519 AAAAk puni-test-vm');
  writeFileSync(join(scratch, 'starter.ts'), starter);
  return scratch;
}

function startVm(scratch: string, name: string) {
  const child = Bun.spawn(
    [process.execPath, 'starter.ts', scratch, name, join(scratch, 'release')],
    { cwd: scratch, stdout: 'pipe', stderr: 'pipe' },
  );
  onTestFinished(() => {
    child.kill();
  });
  return child;
}

/** Waits until `path` exists, or `child` ends without it, which is a fault named by its errors. */
async function awaitFile(path: string, child: ReturnType<typeof startVm>): Promise<void> {
  const deadline = Date.now() + 30_000;
  while (!existsSync(path) && child.exitCode === null && Date.now() < deadline) {
    await Bun.sleep(10);
  }
  if (!existsSync(path)) {
    throw new Error(`${path} never appeared: ${await new Response(child.stderr).text()}`);
  }
}

async function endedOf(scratch: string, name: string, child: ReturnType<typeof startVm>) {
  await awaitFile(join(scratch, `${name}.ended`), child);
  expect(await child.exited).toBe(0);
  return JSON.parse(readFileSync(join(scratch, `${name}.ended`), 'utf8')) as {
    readonly started: boolean;
    readonly said?: string;
  };
}

test('[p20] a vm up and a second start racing on the same free memory are serialized', async () => {
  // 4 GiB free: enough for one 3 GiB VM, not for two.
  const scratch = await scratchMachine(4 * gib);
  const first = startVm(scratch, 't1bast1');
  await awaitFile(join(scratch, 't1bast1.running'), first);

  // The second passes its first reading, prepares, and then waits: the first holds the lock.
  const second = startVm(scratch, 't2bast1');
  await awaitFile(join(scratch, 't2bast1.prepared'), second);
  await Bun.sleep(300);
  expect(existsSync(join(scratch, 't2bast1.running'))).toBe(false);
  expect(existsSync(join(scratch, 't2bast1.ended'))).toBe(false);

  // Once the first VM runs and holds its memory, the second reads MemAvailable again and refuses.
  writeFileSync(join(scratch, 'release'), '');
  expect(await endedOf(scratch, 't1bast1', first)).toEqual({ started: true });
  const refused = await endedOf(scratch, 't2bast1', second);
  expect(refused.started).toBe(false);
  expect(refused.said).toContain(
    'the test VM t2bast1 needs 3 GiB of memory and this host has 1.0 GiB free',
  );
  expect(existsSync(join(scratch, 't2bast1.running'))).toBe(false);
  expect(existsSync(join(scratch, 'state', 'puni', 'host-memory.lock'))).toBe(false);
});

test('[p20] test VMs read free memory through the host-memory resource and refuse below their need', async () => {
  const { hostMemoryOn, meminfoOf } = await loadHostMemory();
  // The host memory reads MemAvailable from /proc/meminfo, as services up reads it too.
  const host = await hostWith({ '/proc/meminfo': meminfoOf(5 * gib) });
  const hostMemory = hostMemoryOn(host.services.fileSystem());
  expect(hostMemory.availableKiB()).toBe(5 * gib);

  // Below its need, a VM refuses naming its need and the free memory, before anything runs.
  const short = testVmsOn(host.services.fileSystem(), hostMemory);
  const size = { memoryGiB: 8, processors: 4, diskGiB: 40 };
  const thrown = await failureOf(short.vms.up('/a', 't1plat1', 2299, size));
  expect(Reflect.get(Object(thrown), '_tag')).toBe('puni/dash-ops/TestVmHostShort');
  expect(String(thrown)).toContain(
    'the test VM t1plat1 needs 8 GiB of memory and this host has 5.0 GiB free',
  );
  expect(short.ran).toEqual([]);

  // Test VMs count only what the resource they are given reads, not /proc/meminfo themselves.
  const given: PuniHostMemoryResource = { ...hostMemory, availableKiB: () => 9 * gib };
  const fits = testVmsOn(host.services.fileSystem(), given);
  expect(await failureOf(fits.vms.up('/a', 't1plat1', 2299, size))).toBeUndefined();
  expect(fits.ran.find((line) => line.includes('--detach'))).toContain(' -m 8192 -smp 4 ');

  // A meminfo with no MemAvailable is refused by its path: free memory is then unknown.
  const blind = hostMemoryOn(
    (await hostWith({ '/proc/meminfo': 'MemTotal: 1 kB\n' })).services.fileSystem(),
  );
  assert.throws(() => blind.availableKiB(), {
    message: '/proc/meminfo says no MemAvailable, so how much memory this host has free is unknown',
  });
});

test('[p20] a host memory lock left by an earlier boot is taken over', async () => {
  const { hostMemoryOn, meminfoOf, ownerOf } = await loadHostMemory();
  const lock = '/state/puni/host-memory.lock';
  const earlier = ownerOf(5151, '99999999-8888-4777-8666-555555555555');
  const host = await hostWith({ '/proc/meminfo': meminfoOf(9 * gib), [lock]: earlier });
  const fileSystem = host.services.fileSystem();
  const hostMemory = hostMemoryOn(fileSystem);
  expect(hostMemory.lockPath()).toBe(lock);

  // vm up passes it, with no one deleting it, though a process of that id runs in this boot.
  const { vms, ran } = testVmsOn(fileSystem, hostMemory);
  expect(await failureOf(vms.up('/a', 't1bast1', 2201))).toBeUndefined();
  expect(ran.some((line) => line.includes('--detach'))).toBe(true);
  expect(fileSystem.exists(lock)).toBe(false);

  // So does what services up holds the lock for.
  fileSystem.write(lock, earlier);
  expect(await hostMemory.runHoldingLock(() => 'services started')).toBe('services started');
  expect(fileSystem.exists(lock)).toBe(false);
});

test('[p20] a host memory lock a live owner keeps past the wait is an error naming the file and its owner', async () => {
  const { hostMemoryOn, meminfoOf, ownerOf } = await loadHostMemory();
  const lock = '/state/puni/host-memory.lock';
  const live = ownerOf(5151);
  const host = await hostWith({ '/proc/meminfo': meminfoOf(9 * gib), [lock]: live });
  const fileSystem = host.services.fileSystem();
  const hostMemory = hostMemoryOn(fileSystem);
  let worked = false;
  const thrown = await failureOf(
    hostMemory.runHoldingLock(() => {
      worked = true;
    }),
  );
  expect(Reflect.get(Object(thrown), '_tag')).toBe('puni/dash-ops/HostMemoryLockHeld');
  expect(String(thrown)).toContain(`${lock} is still held by ${live} after 600 s`);
  expect(worked).toBe(false);
  expect(fileSystem.readText(lock)).toBe(live);
});
