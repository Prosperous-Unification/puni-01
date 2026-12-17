import { join } from 'node:path';
import type {
  PuniClock,
  PuniFileSystem,
  PuniHostState,
  PuniTimers,
} from '@puni-monorepo/shared-ports';
import {
  readProcessOwner,
  releaseLock,
  removeLeftoverGuards,
  tryTakeLock,
} from '@puni-monorepo/shared-test-services';
import type { PuniHostMemoryResource } from './contract';
import { PuniHostMemoryLockHeld, PuniHostMemoryUnreadable } from './failures';

export interface PuniHostMemoryRequirements {
  readonly fileSystem: PuniFileSystem;
  readonly hostState: PuniHostState;
  readonly clock: PuniClock;
  readonly timers: PuniTimers;
}

/**
 * How long a start waits for the host memory lock a live owner holds, trying again every
 * `everyMs`. A holder keeps it only from its memory reading until its process runs.
 */
export const hostMemoryLockWait = { limitMs: 10 * 60_000, everyMs: 1_000 } as const;

const meminfo = '/proc/meminfo';

const ownerOnlyDirectory = 0o700;

/** The memory free for a new process, in KiB, as `text`, a /proc/meminfo, says it. */
export function availableKiBOf(text: string): number | undefined {
  const found = /^MemAvailable:\s+(\d+) kB$/mu.exec(text)?.[1];
  return found === undefined ? undefined : Number(found);
}

export function createHostMemory({
  fileSystem,
  hostState,
  clock,
  timers,
}: PuniHostMemoryRequirements): PuniHostMemoryResource {
  const lockPath = () => join(hostState.directory(), 'host-memory.lock');
  const pause = (ms: number) =>
    new Promise<void>((resolve) => {
      timers.after(ms, resolve);
    });

  /** Takes the lock for `owner`, waiting while a live owner holds it, up to the limit. */
  const takeLock = async (path: string, owner: string): Promise<void> => {
    const started = clock.now().getTime();
    for (;;) {
      const attempt = tryTakeLock(fileSystem, path, owner);
      if (attempt.kind === 'taken') return;
      const waited = clock.now().getTime() - started;
      if (waited >= hostMemoryLockWait.limitMs) {
        throw new PuniHostMemoryLockHeld({
          details: {
            path,
            owner: attempt.owner ?? 'an owner that released it as it was read',
            waitedSeconds: Math.round(waited / 1000),
          },
        });
      }
      await pause(hostMemoryLockWait.everyMs);
    }
  };

  return {
    lockPath,
    availableKiB() {
      const found = fileSystem.exists(meminfo)
        ? availableKiBOf(fileSystem.readText(meminfo))
        : undefined;
      if (found === undefined) throw new PuniHostMemoryUnreadable({ details: { path: meminfo } });
      return found;
    },
    async runHoldingLock(work) {
      fileSystem.makeDirectory(hostState.directory(), ownerOnlyDirectory);
      const path = lockPath();
      const owner = readProcessOwner(fileSystem);
      await takeLock(path, owner);
      removeLeftoverGuards(fileSystem, path, owner);
      try {
        return await work();
      } finally {
        releaseLock(fileSystem, path, owner);
      }
    },
  };
}
