import { describe, expect, test } from 'bun:test';
import { createSystemTimers } from '@puni-monorepo/shared-adapters';
import type { PuniTimers } from '@puni-monorepo/shared-ports';
import { createManualTimers } from './timers';

/** In milliseconds: the interval every call here repeats at. */
const interval = 5;

/** Timers and how to let several intervals pass: real time for the host's, a beat for the fake. */
interface Subject {
  readonly timers: PuniTimers;
  readonly pass: () => Promise<void>;
}

function openSystemTimers(): Subject {
  return { timers: createSystemTimers(), pass: () => Bun.sleep(interval * 6) };
}

function openManualTimers(): Subject {
  const manual = createManualTimers();
  return {
    timers: manual.timers,
    pass: () => {
      manual.beat();
      return Promise.resolve();
    },
  };
}

describe.each([
  ['the host adapter', openSystemTimers],
  ['the memory fake', openManualTimers],
] as const)('[p10] the timers contract: %s', (_name, open) => {
  test('a repeating call beats as intervals pass, and never once stopped', async () => {
    const { timers, pass } = open();
    let beats = 0;
    const call = timers.every(interval, () => {
      beats += 1;
    });
    expect(beats).toBe(0);
    await pass();
    const passed = beats;
    expect(passed).toBeGreaterThan(0);
    await pass();
    expect(beats).toBeGreaterThan(passed);

    call.stop();
    const stopped = beats;
    await pass();
    expect(beats).toBe(stopped);
    call.stop();
  });

  test('stopping one repeating call leaves another beating', async () => {
    const { timers, pass } = open();
    const beats = { kept: 0, stopped: 0 };
    const kept = timers.every(interval, () => {
      beats.kept += 1;
    });
    timers
      .every(interval, () => {
        beats.stopped += 1;
      })
      .stop();

    await pass();
    kept.stop();

    expect(beats.kept).toBeGreaterThan(0);
    expect(beats.stopped).toBe(0);
  });
});
