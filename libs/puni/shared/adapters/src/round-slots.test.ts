import { describe, expect, test } from 'bun:test';
import { throws } from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createPerformanceLog,
  createProcessStopper,
  readProcStart,
} from './round-slots.repository';

/**
 * A process in a group of its own that ignores SIGTERM, as a stubborn agent does, answered once it
 * says it ignores it.
 */
async function stubborn() {
  const child = Bun.spawn(['sh', '-c', 'trap "" TERM; echo ready; while :; do sleep 0.1; done'], {
    detached: true,
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  const reader = child.stdout.getReader();
  await reader.read();
  reader.releaseLock();
  return child;
}

describe('[p20] createProcessStopper', () => {
  test('a process that ignores SIGTERM is killed, and stop waits until it has ended', async () => {
    const stopper = createProcessStopper();
    const child = await stubborn();
    const identity = await stopper.identify(child.pid);
    expect(identity).toBeString();

    await stopper.stop(child.pid, identity ?? '');

    expect(await child.exited).toBe(137);
    expect(await stopper.identify(child.pid)).toBeUndefined();
  });

  test('a process holding the id under another identity is not signalled', async () => {
    const stopper = createProcessStopper();
    const child = await stubborn();
    try {
      await stopper.stop(child.pid, 'a process that ended long ago');

      expect(await stopper.identify(child.pid)).toBeString();
      expect(child.exitCode).toBeNull();
    } finally {
      process.kill(-child.pid, 'SIGKILL');
      await child.exited;
    }
  });
});

describe('[p20] readProcStart', () => {
  const failing = (code: string) => (): string => {
    throw Object.assign(new Error(code), { code });
  };

  test.each(['ENOENT', 'ESRCH'])(
    'a stat read that fails %s is a process that has ended',
    (code) => {
      expect(readProcStart(1, failing(code))).toBeUndefined();
    },
  );

  test('any other read failure is thrown', () => {
    throws(() => readProcStart(1, failing('EACCES')), /^Error: EACCES$/u);
  });
});

describe('[p10] createPerformanceLog', () => {
  test('failure text in a line is stored as [redacted]', async () => {
    const state = mkdtempSync(join(tmpdir(), 'puni-performance-log-'));
    const saved = process.env['PUNI_STATE_HOME'];
    process.env['PUNI_STATE_HOME'] = state;
    const githubToken = `${['gh', 'p_'].join('')}${'a1B2'.repeat(9)}`;
    try {
      await createPerformanceLog().append({
        event: 'ended',
        outcome: { kind: 'failed', reason: `claude: ${githubToken}` },
        stderr: githubToken,
      });

      const line = readFileSync(join(state, 'rounds.jsonl'), 'utf8');
      expect(line).not.toContain(githubToken);
      expect(JSON.parse(line)).toEqual({
        event: 'ended',
        outcome: { kind: 'failed', reason: 'claude: [redacted]' },
        stderr: '[redacted]',
      });
    } finally {
      if (saved === undefined) Reflect.deleteProperty(process.env, 'PUNI_STATE_HOME');
      else process.env['PUNI_STATE_HOME'] = saved;
      rmSync(state, { recursive: true, force: true });
    }
  });
});
