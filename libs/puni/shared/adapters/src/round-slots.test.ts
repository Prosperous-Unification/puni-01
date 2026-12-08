import { describe, expect, test } from 'bun:test';
import { createProcessStopper } from './round-slots.repository';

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
