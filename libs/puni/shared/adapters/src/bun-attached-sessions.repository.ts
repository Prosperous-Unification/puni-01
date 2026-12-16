import { closeSync, mkdtempSync, openSync, rmSync, statSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { describeCause } from '@puni-monorepo/shared-failures';
import type {
  PuniAttachedSession,
  PuniAttachedSessions,
  PuniSignalGuard,
  PuniStartedSession,
  PuniUnstartedSession,
} from '@puni-monorepo/shared-ports';
import { PuniPathNotAbsolute } from './failures';

const guardedSignals = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;

/** The prefix of every private directory, so a leftover one says what made it. */
const privateDirectoryPrefix = 'puni-';

/** @throws PuniPathNotAbsolute so no path resolves against the working directory. */
function absolute(path: string): string {
  if (!isAbsolute(path)) throw new PuniPathNotAbsolute({ details: { path } });
  return path;
}

/** Loops, since a write to a pipe may take fewer bytes than it was given. */
function writeWhole(descriptor: number, text: string): void {
  const bytes = Buffer.from(text);
  let written = 0;
  while (written < bytes.length) {
    written += writeSync(descriptor, bytes, written);
  }
}

function startedSession(child: Bun.Subprocess): PuniStartedSession {
  // Bun resolves `exited` to 128 plus the signal's number when a signal ended the child.
  const exited = child.exited;
  return {
    kind: 'started',
    exited,
    // Signalling a child that has ended already does nothing, so a second stop is harmless.
    async stop(graceMs) {
      child.kill('SIGTERM');
      let timer: ReturnType<typeof setTimeout> | undefined;
      const graceOver = new Promise<'grace over'>((resolve) => {
        timer = setTimeout(() => {
          resolve('grace over');
        }, graceMs);
      });
      // The timer is cleared once the child ends, so it holds this process no longer than that.
      const first = await Promise.race([exited, graceOver]);
      clearTimeout(timer);
      if (first === 'grace over') child.kill('SIGKILL');
      return exited;
    },
  };
}

function unstartedSession(cause: unknown): PuniUnstartedSession {
  return { kind: 'unstarted', reason: describeCause(cause) };
}

function guardSignals(): PuniSignalGuard {
  let first: string | undefined;
  let announce: (signal: string) => void = () => undefined;
  const whenNoted = new Promise<string>((resolve) => {
    announce = resolve;
  });
  const note = (signal: NodeJS.Signals) => {
    if (first !== undefined) return;
    first = signal;
    announce(signal);
  };
  for (const signal of guardedSignals) process.on(signal, note);
  return {
    noted: () => first,
    whenNoted,
    release() {
      for (const signal of guardedSignals) process.off(signal, note);
    },
  };
}

export function createBunAttachedSessions(): PuniAttachedSessions {
  return {
    startAttached(argv, { cwd }): PuniAttachedSession {
      // Refused as unstarted rather than thrown, so the caller reports it as it reports any start.
      if (!isAbsolute(cwd))
        return unstartedSession(new PuniPathNotAbsolute({ details: { path: cwd } }));
      let child;
      try {
        child = Bun.spawn([...argv], { cwd, stdio: ['inherit', 'inherit', 'inherit'] });
      } catch (cause) {
        return unstartedSession(cause);
      }
      return startedSession(child);
    },
    guardSignals,
    which: (tool) => Bun.which(tool) ?? undefined,
    temporaryBase(variables) {
      const runtime = variables['XDG_RUNTIME_DIR'];
      const usable =
        runtime !== undefined &&
        isAbsolute(runtime) &&
        statSync(runtime, { throwIfNoEntry: false })?.isDirectory() === true;
      return usable ? runtime : tmpdir();
    },
    makePrivateDirectory: (base) => mkdtempSync(join(absolute(base), privateDirectoryPrefix)),
    writePrivateFile(path, text) {
      rmSync(absolute(path), { force: true });
      // Exclusive, so a link planted at the path between the removal and here is not followed.
      const descriptor = openSync(path, 'wx', 0o600);
      try {
        writeWhole(descriptor, text);
      } finally {
        closeSync(descriptor);
      }
    },
    removePrivateFile(path) {
      rmSync(absolute(path), { force: true });
    },
    removeDirectory(path) {
      rmSync(absolute(path), { recursive: true, force: true });
    },
    writeStdout(text) {
      writeWhole(1, text);
    },
    writeStderr(text) {
      writeWhole(2, text);
    },
  };
}
