import { afterEach, describe, expect, jest, test } from 'bun:test';
import { memorySlots } from '@puni-monorepo/shared-testing';
import type { AgentProfile } from './agent-port';
import { noProfiles } from './agent-profiles';
import { slotMs, takeSlot } from './round-guards';

const profile = {
  name: 'writer',
  agent: { strategy: 'cli', agent: 'fake' },
  model: { model: 'm-1' },
  credential: { source: 'hostLogin' },
  endpoint: { kind: 'vendor' },
  permissions: {
    subscriptionLogin: 'allowed',
    push: 'allowed',
    pullRequest: 'allowed',
    tools: { read: 'allowed', edit: 'allowed', execute: 'allowed', fetch: 'allowed' },
  },
  limits: { refusals: 3, roundTimeoutMs: 30 * 60 * 1000 },
} as unknown as AgentProfile;

afterEach(() => {
  jest.useRealTimers();
});

describe('the slot of a host login', () => {
  test('is held while its round runs, and lapses soon after a process holding it dies', async () => {
    jest.useFakeTimers();
    // The round's process dies when the timers are cleared: nothing renews its slot after.
    let now = Date.UTC(2031, 0, 1);
    const slots = memorySlots();
    const context = { profiles: noProfiles, slots, now: () => new Date(now).toISOString() };
    const free = await takeSlot(context, profile, new AbortController().signal);

    now += 5 * slotMs;
    for (let beat = 0; beat < 15; beat += 1) jest.advanceTimersByTime(slotMs / 3);
    await Promise.resolve();
    expect(await slots.acquire('cli/fake', 1, 'another round', now, now + slotMs)).toBe(false);

    jest.clearAllTimers();
    now += slotMs + 1;
    expect(await slots.acquire('cli/fake', 1, 'another round', now, now + slotMs)).toBe(true);
    await free?.();
  });
});
