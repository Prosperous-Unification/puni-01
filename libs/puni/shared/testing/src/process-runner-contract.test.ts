import { describe, expect, test } from 'bun:test';
import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBunProcessRunner } from '@puni-monorepo/shared-adapters';
import type { PuniProcessRunner } from '@puni-monorepo/shared-ports';
import { createMemoryProcessRunner } from './memory-host';
import { removeScratchDirectoriesAfterAll } from './scratch-directories';

const scratchDirectories = removeScratchDirectoriesAfterAll();

const exitSeven = ['sh', '-c', 'exit 7'];
const subjects: readonly (readonly [string, () => PuniProcessRunner])[] = [
  ['the bun adapter', createBunProcessRunner],
  ['the memory fake', () => createMemoryProcessRunner({}, { [exitSeven.join(' ')]: 7 })],
];

describe.each(subjects)('[p10] the ProcessRunner attached contract: %s', (_name, open) => {
  const runner = open();

  test('a child that exits returns its exit code', () => {
    expect(runner.runAttached(exitSeven, { cwd: tmpdir() })).toEqual({
      kind: 'exited',
      exitCode: 7,
    });
  });

  test('a program that cannot start is unstarted, not an exit', () => {
    expect(runner.runAttached(['puni-no-such-program'], { cwd: tmpdir() }).kind).toBe('unstarted');
  });
});

describe('[p20] the bun adapter run', () => {
  test('a child has the environment of this process with the one given added', () => {
    const argv = ['sh', '-c', 'echo "$PATH $PUNI_ADDED"'];
    const outcome = createBunProcessRunner().run(argv, {
      cwd: tmpdir(),
      env: { PUNI_ADDED: 'added' },
    });
    expect(outcome).toEqual({
      kind: 'exited',
      exitCode: 0,
      stdout: `${process.env['PATH'] ?? ''} added\n`,
      stderr: '',
    });
  });

  test('a child lacks a variable given as undefined', () => {
    const outcome = createBunProcessRunner().run(['sh', '-c', 'echo "${HOME-unset}"'], {
      cwd: tmpdir(),
      env: { HOME: undefined },
    });
    expect(outcome).toMatchObject({ exitCode: 0, stdout: 'unset\n' });
  });
});

describe('[p20] the bun adapter run awaited', () => {
  test('a child runs while this process keeps working, and its output comes back', async () => {
    let beats = 0;
    const timer = setInterval(() => {
      beats += 1;
    }, 10);
    const outcome = await createBunProcessRunner().runAwaited(
      ['sh', '-c', 'sleep 0.2; echo "out $PUNI_ADDED"; echo err >&2; exit 3'],
      { cwd: tmpdir(), env: { PUNI_ADDED: 'added' } },
    );
    clearInterval(timer);
    expect(outcome).toEqual({
      kind: 'exited',
      exitCode: 3,
      stdout: 'out added\n',
      stderr: 'err\n',
    });
    expect(beats).toBeGreaterThan(5);
  });

  test('aborting its signal kills the child', async () => {
    const stop = new AbortController();
    const started = Date.now();
    const awaited = createBunProcessRunner().runAwaited(['sleep', '30'], {
      cwd: tmpdir(),
      signal: stop.signal,
    });
    setTimeout(() => {
      stop.abort();
    }, 50);
    const outcome = await awaited;
    expect(outcome.kind === 'exited' && outcome.exitCode !== 0).toBe(true);
    expect(Date.now() - started).toBeLessThan(5000);
  });

  test('a program that cannot start is unstarted', async () => {
    expect(
      (await createBunProcessRunner().runAwaited(['puni-no-such-program'], { cwd: tmpdir() })).kind,
    ).toBe('unstarted');
  });
});

describe('[p30] the bun adapter run attached', () => {
  test('a child a signal ended exits 128 plus the signal number', () => {
    const outcome = createBunProcessRunner().runAttached(['sh', '-c', 'kill -TERM $$'], {
      cwd: tmpdir(),
    });
    expect(outcome).toEqual({ kind: 'exited', exitCode: 143 });
  });

  test('the child reads and writes the standard streams of this process', () => {
    const directory = scratchDirectories.createDirectory('puni-attached-');
    const script = join(directory, 'attached.ts');
    const adapters = new URL('../../adapters/src/index.ts', import.meta.url).pathname;
    writeFileSync(
      script,
      [
        `import { createBunProcessRunner } from ${JSON.stringify(adapters)};`,
        "const outcome = createBunProcessRunner().runAttached(['sh', '-c', 'read line; echo \"got $line\"; echo oops >&2; exit 3'], { cwd: process.cwd() });",
        'process.exitCode = outcome.kind === "exited" ? outcome.exitCode : 99;',
      ].join('\n'),
    );
    const child = Bun.spawnSync([process.execPath, script], {
      cwd: directory,
      stdin: Buffer.from('hello\n'),
    });
    expect([child.exitCode, child.stdout.toString(), child.stderr.toString()]).toEqual([
      3,
      'got hello\n',
      'oops\n',
    ]);
  });
});
