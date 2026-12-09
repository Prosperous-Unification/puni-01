import { describe, expect, test } from 'bun:test';
import {
  createCountingIds,
  createManualTimers,
  createMemorySlots,
} from '@puni-monorepo/shared-testing';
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

describe('[p20] the slot of a host login', () => {
  test('is held while its round runs, and lapses soon after a process holding it dies', async () => {
    // The round's process dies when its timers stop beating: nothing renews its slot after.
    let now = Date.UTC(2031, 0, 1);
    const slots = createMemorySlots();
    const timers = createManualTimers();
    const context = {
      profiles: noProfiles,
      slots,
      now: () => new Date(now).toISOString(),
      timers: timers.timers,
      ids: createCountingIds(),
    };
    const free = await takeSlot(context, profile, new AbortController().signal);

    for (let beat = 0; beat < 15; beat += 1) {
      now += slotMs / 3;
      timers.beat();
    }
    await Promise.resolve();
    expect(
      await slots.acquire('cli/fake', {
        limit: 1,
        holder: 'another round',
        now,
        until: now + slotMs,
      }),
    ).toBe(false);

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
    timers: createManualTimers().timers,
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
