import { afterEach, describe, expect, jest, test } from 'bun:test';
import { createMemorySlots } from '@puni-monorepo/shared-testing';
import type { PuniAgentAdapter, PuniAgentProfile } from './agent-port';
import { noProfiles } from './agent-profiles';
import type { PuniRoundContext } from './agent-rounds';
import { runAdapter, slotMs, takeSlot } from './round-guards';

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
} as unknown as PuniAgentProfile;

afterEach(() => {
  jest.useRealTimers();
});

describe('[p20] the slot of a host login', () => {
  test('is held while its round runs, and lapses soon after a process holding it dies', async () => {
    jest.useFakeTimers();
    // The round's process dies when the timers are cleared: nothing renews its slot after.
    let now = Date.UTC(2031, 0, 1);
    const slots = createMemorySlots();
    const context = { profiles: noProfiles, slots, now: () => new Date(now).toISOString() };
    const free = await takeSlot(context, profile, new AbortController().signal);

    now += 5 * slotMs;
    for (let beat = 0; beat < 15; beat += 1) jest.advanceTimersByTime(slotMs / 3);
    await Promise.resolve();
    expect(
      await slots.acquire('cli/fake', {
        limit: 1,
        holder: 'another round',
        now,
        until: now + slotMs,
      }),
    ).toBe(false);

    jest.clearAllTimers();
    now += slotMs + 1;
    expect(
      await slots.acquire('cli/fake', {
        limit: 1,
        holder: 'another round',
        now,
        until: now + slotMs,
      }),
    ).toBe(true);
    await free?.();
  });
});

describe('[p30] a round through its adapter', () => {
  const context = {
    workspace: { kind: 'workspace', directory: '/nowhere', environment: {} },
    ambient: {},
    observe: () => undefined,
    resolveSecret: () => Promise.reject(new Error('no secret is asked')),
  } as unknown as PuniRoundContext;
  const round = {
    executionKey: 'k',
    conversation: { kind: 'opening', id: 'c' },
    ask: { kind: 'task' },
    task: 'write',
    instructions: 'Write.',
    input: {},
    replySchema: {},
    rememberSession: () => Promise.resolve(),
    rememberProcess: () => Promise.resolve(),
  } as unknown as Parameters<typeof runAdapter>[4];
  const stuck = {
    ambientNames: () => [],
    performRound: () => new Promise<never>(() => undefined),
  } as unknown as PuniAgentAdapter;

  test('ends timed out when its adapter does not stop within the grace after its limit', async () => {
    const limited = { ...profile, limits: { refusals: 3, roundTimeoutMs: 50 } } as PuniAgentProfile;

    const outcome = await runAdapter(
      context,
      stuck,
      limited,
      new AbortController().signal,
      round,
      50,
    );

    expect(outcome).toEqual({ kind: 'timedOut', afterMs: 50 });
  });

  test('ends cancelled when its adapter does not stop within the grace after a cancel', async () => {
    const controller = new AbortController();
    setTimeout(() => {
      controller.abort();
    }, 20);

    expect(await runAdapter(context, stuck, profile, controller.signal, round, 50)).toEqual({
      kind: 'cancelled',
    });
  });
});
