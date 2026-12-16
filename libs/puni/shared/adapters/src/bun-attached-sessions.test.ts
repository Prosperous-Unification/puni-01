import { describe, expect, test } from 'bun:test';
import { throws } from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { PuniPathNotAbsolute } from './failures';

/** In milliseconds: room for a child to start, be signalled and be reaped on a loaded host. */
const processCaseLimit = 15_000;

const repositoryFile = join(import.meta.dir, 'bun-attached-sessions.repository.ts');

/** The adapter, imported here so that its absence fails these tests rather than their file. */
async function sessions() {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { createBunAttachedSessions } = await import('./bun-attached-sessions.repository');
  return createBunAttachedSessions();
}

function scratch(): string {
  return mkdtempSync(join(tmpdir(), 'puni-attached-sessions-test-'));
}

async function untilExists(path: string): Promise<void> {
  while (!existsSync(path)) await Bun.sleep(10);
}

function modeOf(path: string): number {
  return statSync(path).mode & 0o777;
}

describe('[p20] createBunAttachedSessions', () => {
  test(
    'attached sessions: a started child is stopped with SIGTERM within the grace',
    async () => {
      const attached = await sessions();
      const session = attached.startAttached(['sleep', '30'], { cwd: tmpdir() });
      if (session.kind !== 'started') throw new Error(`sleep did not start: ${session.reason}`);

      const began = performance.now();
      const code = await session.stop(5_000);

      expect(code).toBe(143);
      expect(await session.exited).toBe(143);
      expect(performance.now() - began).toBeLessThan(5_000);
    },
    processCaseLimit,
  );

  test(
    'attached sessions: a child that ignores SIGTERM is killed after the grace',
    async () => {
      const attached = await sessions();
      const directory = scratch();
      const ready = join(directory, 'ready');
      try {
        const session = attached.startAttached(
          ['sh', '-c', `trap "" TERM; touch '${ready}'; while :; do sleep 0.1; done`],
          { cwd: directory },
        );
        if (session.kind !== 'started') throw new Error(`sh did not start: ${session.reason}`);
        await untilExists(ready);

        const began = performance.now();
        const code = await session.stop(300);

        expect(code).toBe(137);
        expect(performance.now() - began).toBeGreaterThanOrEqual(290);
      } finally {
        rmSync(directory, { recursive: true, force: true });
      }
    },
    processCaseLimit,
  );

  test(
    'attached sessions: a signal sent to this process is only noted, and released handlers are gone',
    async () => {
      const attached = await sessions();
      const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;
      const before = signals.map((signal) => process.listenerCount(signal));
      const guard = attached.guardSignals();
      expect(guard.noted()).toBeUndefined();
      expect(signals.map((signal) => process.listenerCount(signal))).toEqual(
        before.map((count) => count + 1),
      );

      process.kill(process.pid, 'SIGTERM');
      expect(await guard.whenNoted).toBe('SIGTERM');
      process.kill(process.pid, 'SIGHUP');
      await Bun.sleep(50);

      expect(guard.noted()).toBe('SIGTERM');
      guard.release();
      guard.release();
      expect(signals.map((signal) => process.listenerCount(signal))).toEqual(before);
    },
    processCaseLimit,
  );

  test('attached sessions: the private directory is 0700 and the private file 0600, and removing an absent file is no error', async () => {
    const attached = await sessions();
    const base = scratch();
    try {
      const directory = attached.makePrivateDirectory(base);
      expect(directory.startsWith(join(base, 'puni-'))).toBeTrue();
      expect(modeOf(directory)).toBe(0o700);

      const file = join(directory, 'kubeconfig');
      attached.writePrivateFile(file, 'first');
      expect(modeOf(file)).toBe(0o600);
      writeFileSync(file, 'loosened', { mode: 0o644 });
      attached.writePrivateFile(file, 'second');
      expect(modeOf(file)).toBe(0o600);
      expect(readFileSync(file, 'utf8')).toBe('second');

      attached.removePrivateFile(file);
      attached.removePrivateFile(file);
      expect(existsSync(file)).toBeFalse();

      attached.writePrivateFile(file, 'third');
      attached.removeDirectory(directory);
      attached.removeDirectory(directory);
      expect(existsSync(directory)).toBeFalse();
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  test('attached sessions: a relative path is refused before anything changes', async () => {
    const attached = await sessions();
    throws(() => {
      attached.makePrivateDirectory('relative');
    }, PuniPathNotAbsolute);
    throws(() => {
      attached.writePrivateFile('relative/file', 'text');
    }, PuniPathNotAbsolute);
    throws(() => {
      attached.removePrivateFile('relative/file');
    }, PuniPathNotAbsolute);
    throws(() => {
      attached.removeDirectory('relative');
    }, PuniPathNotAbsolute);

    const cwd = 'puni-attached-sessions-relative-cwd';
    const marker = join(tmpdir(), 'puni-attached-sessions-relative-cwd-ran');
    rmSync(marker, { force: true });
    const session = attached.startAttached(['touch', marker], { cwd });
    expect(session.kind).toBe('unstarted');
    expect(session.kind === 'unstarted' ? session.reason : '').toContain(cwd);
    await Bun.sleep(100);
    expect(existsSync(marker)).toBeFalse();
  });

  test('attached sessions: a missing program is unstarted with its reason', async () => {
    const attached = await sessions();
    const program = 'puni-attached-sessions-no-such-program';

    const session = attached.startAttached([program], { cwd: tmpdir() });

    expect(session.kind).toBe('unstarted');
    expect(session.kind === 'unstarted' ? session.reason : '').toContain(program);
    expect(attached.which(program)).toBeUndefined();
    expect(attached.which('sh')).toStartWith('/');
  });

  test(
    'attached sessions: text written to stdout and stderr reaches the process streams',
    async () => {
      const script = [
        `const { createBunAttachedSessions } = await import(${JSON.stringify(repositoryFile)});`,
        'const attached = createBunAttachedSessions();',
        "attached.writeStdout('to stdout\\n');",
        "attached.writeStderr('to stderr\\n');",
      ].join('\n');
      const child = Bun.spawn([process.execPath, '-e', script], {
        cwd: resolve(import.meta.dir, '../../../../..'),
        stdin: 'ignore',
        stdout: 'pipe',
        stderr: 'pipe',
      });

      const [stdout, stderr, code] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
      ]);

      expect({ stdout, stderr, code }).toEqual({
        stdout: 'to stdout\n',
        stderr: 'to stderr\n',
        code: 0,
      });
    },
    processCaseLimit,
  );

  test('attached sessions: the temporary base is XDG_RUNTIME_DIR when it is a directory, else the system temp directory', async () => {
    const attached = await sessions();
    const runtime = scratch();
    const file = join(runtime, 'not-a-directory');
    writeFileSync(file, '');
    try {
      expect(attached.temporaryBase({ XDG_RUNTIME_DIR: runtime })).toBe(runtime);
      expect(attached.temporaryBase({ XDG_RUNTIME_DIR: file })).toBe(tmpdir());
      expect(attached.temporaryBase({ XDG_RUNTIME_DIR: join(runtime, 'absent') })).toBe(tmpdir());
      expect(attached.temporaryBase({ XDG_RUNTIME_DIR: 'relative' })).toBe(tmpdir());
      expect(attached.temporaryBase({ XDG_RUNTIME_DIR: undefined })).toBe(tmpdir());
      expect(attached.temporaryBase({})).toBe(tmpdir());
    } finally {
      rmSync(runtime, { recursive: true, force: true });
    }
  });
});
