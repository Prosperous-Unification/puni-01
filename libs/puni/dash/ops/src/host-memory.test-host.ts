import type { PuniClock, PuniFileSystem, PuniTimers } from '@puni-monorepo/shared-ports';
import type { PuniMemoryTree } from '@puni-monorepo/shared-testing';
import type { PuniHostMemoryResource } from './contract';
import { createHostMemory } from './host-memory.resource';

/** For a test that starts no VM: any use of the host's memory is a fault of that test. */
export const unusedHostMemory: PuniHostMemoryResource = {
  lockPath: () => {
    throw new Error('this test starts nothing, so it reads no host memory lock');
  },
  availableKiB: () => {
    throw new Error('this test starts nothing, so it reads no free memory');
  },
  runHoldingLock: () => Promise.reject(new Error('this test starts nothing, so it takes no lock')),
};

/** The boot of the machine a memory host stands for. */
const thisBoot = '11111111-2222-4333-8444-555555555555';

/** A /proc/PID/stat of process `pid` that started at `started`, after a name holding spaces. */
const statOf = (pid: number, started: number) =>
  `${String(pid)} (bun test) S ${Array.from({ length: 18 }, () => '0').join(' ')} ${String(started)} 0\n`;

/** The process files a lock reads: this boot, this namespace, this process and `alive` others. */
export function processTree(alive: readonly number[] = []): PuniMemoryTree {
  return {
    '/proc/sys/kernel/random/boot_id': `${thisBoot}\n`,
    '/proc/self/ns/pid': { symlink: 'pid:[4026531836]' },
    '/proc/self/stat': statOf(4242, 777),
    '/proc/4242/stat': statOf(4242, 777),
    ...Object.fromEntries(alive.map((pid) => [`/proc/${String(pid)}/stat`, statOf(pid, 900)])),
  };
}

/** The owner a lock records for process `pid` of {@link processTree}, under `boot`. */
export const ownerOf = (pid: number, boot = thisBoot): string =>
  `${boot} pid:[4026531836] ${String(pid)} 900`;

/** `free` KiB available, as /proc/meminfo says it. */
export const meminfoOf = (free: number): string =>
  `MemTotal:       33554432 kB\nMemAvailable:   ${String(free)} kB\n`;

/** A clock that each wait moves on by its delay at once, so a test waits for no real time. */
export function createFastClock(): { readonly clock: PuniClock; readonly timers: PuniTimers } {
  let now = Date.parse('2026-12-16T00:00:00Z');
  const after = (delayMs: number, call: () => void) => {
    now += delayMs;
    queueMicrotask(call);
    return { stop: () => undefined };
  };
  return {
    clock: { now: () => new Date(now) },
    timers: { after, every: after },
  };
}

/** The host memory of a memory host's `fileSystem`, its state directory under /state. */
export function hostMemoryOn(fileSystem: PuniFileSystem): PuniHostMemoryResource {
  return createHostMemory({
    fileSystem,
    hostState: { directory: () => '/state/puni' },
    ...createFastClock(),
  });
}
