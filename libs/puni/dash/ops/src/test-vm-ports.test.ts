import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createMemoryHost } from '@puni-monorepo/shared-testing';
import type { PuniProcessOutcome } from '@puni-monorepo/shared-ports';
import { hostMemoryOn, meminfoOf, processTree } from './host-memory.test-host';
import { createOpsServices } from './ops-services.feature';
import { unusedTestServicesCommands } from './services-docker.test-host';
import { createTestVms, forwardedPorts } from './test-vms.resource';
import { caseFilePath, readCaseFile } from './verify-cases';

const ansible = join(import.meta.dir, '..', '..', '..', '..', '..', 'infra', 'ansible');
const cache = '/cache/puni/test-vms';
const checksum = 'a'.repeat(64);

/**
 * `up` of one VM on a host with `freeKiB` of memory free, every program it runs answering as a
 * working host would: the commands it ran, and what it threw.
 */
async function startedOn(freeKiB: number, size?: unknown) {
  const host = createMemoryHost({
    ...processTree(),
    '/proc/meminfo': meminfoOf(freeKiB),
    '/a/versions.json': JSON.stringify({
      testImage: { url: 'https://example.test/base.img', checksum: `sha256:${checksum}` },
    }),
    '/a/tests/vm/Containerfile': 'FROM scratch\n',
    [`${cache}/base.img`]: 'image',
    [`${cache}/id_ed25519`]: 'key',
    [`${cache}/id_ed25519.pub`]: 'ssh-ed25519 AAAAk puni-test-vm',
  });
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
    fileSystem: host.services.fileSystem(),
    ambientEnvironment: { variables: () => ({ XDG_CACHE_HOME: '/cache' }) },
    hostMemory: hostMemoryOn(host.services.fileSystem()),
  });
  let thrown: unknown;
  try {
    await (vms.up as (...args: readonly unknown[]) => Promise<void>)('/a', 't1plat1', 2299, size);
  } catch (error) {
    thrown = error;
  }
  return { ran, thrown };
}

test('[p20] a type has a test VM of its own size, and a host with less memory is refused by name', async () => {
  // The plat type's case file gives its own size; another type's gives none.
  const caseFile = (type: 'plat' | 'bast') =>
    readCaseFile(
      caseFilePath(type),
      readFileSync(join(ansible, caseFilePath(type)), 'utf8'),
      type,
    ) as { readonly vm?: unknown };
  const own = { memoryGiB: 8, processors: 4, diskGiB: 40 };
  expect(caseFile('plat').vm).toEqual(own);
  expect(caseFile('bast').vm).toBeUndefined();

  // The test of a type hands that size to the VM it starts.
  const sizes: unknown[] = [];
  await createOpsServices({
    infraTestRecords: {
      readAnsibleFile: (_: string, path: string) => readFileSync(join(ansible, path), 'utf8'),
      progress: () => ({ path: '/p', write: () => undefined }),
      writeStamp: () => '/s',
      now: () => new Date('2026-12-15T00:00:00Z'),
    } as never,
    nodeShell: {} as never,
    k9sSessions: {} as never,
    testServicesCommands: unusedTestServicesCommands,
    nodeInventory: {} as never,
    dashOpsConvergeHost: { collector: () => Promise.resolve('http://127.0.0.1:4318') } as never,
    convergeController: { pin: () => 'c1', treeOf: () => 'tree1' } as never,
    testVms: {
      names: () => [],
      up: (...args: readonly unknown[]) => {
        sizes.push(args[3]);
        throw new Error('stopped as the VM starts');
      },
    } as never,
    certificates: {} as never,
    workflowCatalog: { list: () => Promise.resolve([]) },
    checkoutRegistry: { locate: () => ({ root: '/repo', type: 'system-state' }) } as never,
    checkoutFiles: { open: () => ({ describe: () => 'directory' }) } as never,
  })
    ['dash ops vm test'].run({
      input: { types: ['plat'], keep: false, quick: false },
      env: { workspace: { root: '/repo' }, actor: { kind: 'agent' } } as never,
    })
    .catch(() => undefined);
  expect(sizes).toEqual([own]);

  // That size is the VM's memory, processors and disk.
  const fits = await startedOn(9 * 1024 * 1024, own);
  expect(fits.thrown).toBeUndefined();
  const boot = fits.ran.find((line) => line.includes('qemu-system-x86_64')) ?? '';
  expect(boot).toContain(' -m 8192 -smp 4 ');
  expect(fits.ran.find((line) => line.includes('qemu-img create'))).toEndWith(' 40G');
  // A type that gives none has every type's size.
  const plain = await startedOn(9 * 1024 * 1024);
  expect(plain.ran.find((line) => line.includes('qemu-system-x86_64'))).toContain(
    ' -m 3072 -smp 2 ',
  );
  expect(plain.ran.find((line) => line.includes('qemu-img create'))).toEndWith(' 20G');

  // A host with less free memory refuses it by name, saying how much it needs, before it starts.
  const short = await startedOn(5 * 1024 * 1024, own);
  expect(Reflect.get(Object(short.thrown), '_tag')).toBe('puni/dash-ops/TestVmHostShort');
  expect(String(short.thrown)).toContain(
    'the test VM t1plat1 needs 8 GiB of memory and this host has 5.0 GiB free',
  );
  expect(short.ran).toEqual([]);
});

describe("[p30] a test VM's forwarded ports", () => {
  test("its boot script forwards Clawpatrol's WireGuard and dashboard ports, and every listed port", async () => {
    const boot = (await startedOn(9 * 1024 * 1024)).ran.find((line) =>
      line.includes('qemu-system-x86_64'),
    );
    const network = boot?.split(' ').find((word) => word.startsWith('user,id=n0,')) ?? '';
    expect(network).toContain('hostfwd=udp::51820-:51820');
    expect(network).toContain('hostfwd=tcp::8080-:8080');
    for (const { protocol, port } of forwardedPorts) {
      expect(network).toContain(`hostfwd=${protocol}::${String(port)}-:${String(port)}`);
    }
  });
});
