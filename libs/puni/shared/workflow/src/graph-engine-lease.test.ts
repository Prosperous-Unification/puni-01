import { afterEach, describe, expect, test } from 'bun:test';
import { rejects } from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Annotation, END, START, StateGraph } from '@langchain/langgraph';
import {
  createHostRunStores,
  createCountingIds,
  createManualTimers,
  createPerformingHost,
  testEnv,
} from '@puni-monorepo/shared-testing';
import type { PuniGraphWorkflow } from './graph-description';
import { createGraphWorkflowEngine } from './graph-engine.feature';
import { puniChannels, createTask } from './graph-tasks';
import { holdingLease } from './graph-lease';
import { PuniWorkflowRefused } from './failures';

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

const State = Annotation.Root({
  ...puniChannels,
  done: Annotation<boolean>({ reducer: (_, next) => next, default: () => false }),
});
type Shape = typeof State.State;
type Update = typeof State.Update;

const minute = 60 * 1000;

/** The heartbeat of a step's lease: a third of its two minutes. */
const beat = (2 * minute) / 3;

/** A workflow of one long task, which ends when the test opens its gate or its signal aborts. */
function longTask(gate: Promise<void>, started: () => void): PuniGraphWorkflow<object> {
  return {
    name: 'long',
    description: 'One long task.',
    inputs: {},
    build: () =>
      new StateGraph(State)
        .addNode(
          ...createTask<Shape, Update>('work', {
            run: async () => {
              started();
              await gate;
              return { done: true };
            },
          }),
        )
        .addEdge(START, 'work')
        .addEdge('work', END),
  };
}

/** The message of the refusal `step` ends in, handled from the start, or `undefined` when it does not. */
function refusalOf(step: Promise<unknown>): Promise<string | undefined> {
  return step.then(
    () => undefined,
    (caught: unknown) => {
      if (caught instanceof PuniWorkflowRefused) return caught.message;
      throw caught;
    },
  );
}

/** Lets the promises a beat started settle. */
async function settle(): Promise<void> {
  for (let turn = 0; turn < 20; turn += 1) await Bun.sleep(0);
}

function open() {
  const root = mkdtempSync(join(tmpdir(), 'puni-graph-lease-'));
  directories.push(root);
  let now = Date.UTC(2031, 0, 1);
  const timers = createManualTimers();
  const engine = createGraphWorkflowEngine({
    runStores: createHostRunStores(),
    clock: { now: () => new Date(now) },
    timers: timers.timers,
    ids: createCountingIds(),
    ...createPerformingHost(),
  });
  let opened: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    opened = resolve;
  });
  let markStarted: () => void = () => undefined;
  const started = new Promise<void>((resolve) => {
    markStarted = resolve;
  });
  return {
    engine,
    timers,
    env: testEnv(root),
    workflow: longTask(gate, markStarted),
    started,
    open: opened,
    pass: (ms: number) => {
      now += ms;
    },
    now: () => now,
    store: () => createHostRunStores().open({ kind: 'sqlite', path: join(root, 'run.sqlite') }),
  };
}

describe('[p20] the lease of a running step', () => {
  test('is renewed while a task runs past the lease, and given back when the step ends', async () => {
    const run = open();
    const answer = run.engine.start(
      run.workflow,
      {},
      { inputs: {}, env: run.env, state: 'run.sqlite' },
    );
    await run.started;

    for (let beats = 0; beats < 9; beats += 1) {
      run.pass(beat);
      run.timers.beat();
      await settle();
    }
    const store = await run.store();
    const [runId = ''] = await store.records.list();
    expect(
      await store.records.lease(runId, {
        holder: 'another step',
        now: run.now(),
        until: run.now() + minute,
      }),
    ).toEqual({
      heldBy: expect.any(String) as unknown as string,
      until: run.now() + 2 * minute,
    });

    run.open();
    expect(await answer).toMatchObject({ status: 'done', outputs: { done: true } });
    expect(run.timers.running()).toBe(0);
    expect(
      await store.records.lease(runId, {
        holder: 'another step',
        now: run.now(),
        until: run.now() + minute,
      }),
    ).toBe(undefined);
    await store.close();
  });

  test('lost to another step, stops the step and keeps nothing of it', async () => {
    const run = open();
    const answer = refusalOf(
      run.engine.start(run.workflow, {}, { inputs: {}, env: run.env, state: 'run.sqlite' }),
    );
    await run.started;
    const store = await run.store();
    const [runId = ''] = await store.records.list();
    const before = await store.records.read(runId);

    run.pass(3 * minute);
    expect(
      await store.records.lease(runId, {
        holder: 'another step',
        now: run.now(),
        until: run.now() + 2 * minute,
      }),
    ).toBe(undefined);
    run.timers.beat();
    await settle();

    expect(await answer).toMatch(
      /the step lost the run .*: its lease could not be renewed before/u,
    );
    run.open();
    expect(await store.records.read(runId)).toEqual(before);
    expect(
      await store.records.renew(runId, {
        holder: 'another step',
        now: run.now(),
        until: run.now() + minute,
      }),
    ).toBe(true);
    expect(run.timers.running()).toBe(0);
    await store.close();
  });

  test('whose renewal answers that another step took it, stops the step', async () => {
    const run = open();
    const answer = refusalOf(
      run.engine.start(run.workflow, {}, { inputs: {}, env: run.env, state: 'run.sqlite' }),
    );
    await run.started;
    const store = await run.store();
    const [runId = ''] = await store.records.list();
    await store.records.release(runId, (await holderOf(store, runId)) ?? '');
    await store.records.lease(runId, {
      holder: 'another step',
      now: run.now(),
      until: run.now() + 2 * minute,
    });

    run.pass(beat);
    run.timers.beat();
    await settle();

    expect(await answer).toMatch(/the step lost the run .*: another step took its lease/u);
    run.open();
    await store.close();
  });

  test('taken by another step it never heard of, keeps nothing the step writes after', async () => {
    const run = open();
    const answer = run.engine
      .start(run.workflow, {}, { inputs: {}, env: run.env, state: 'run.sqlite' })
      .then(
        () => 'answered',
        (caught: unknown) => (caught instanceof Error ? caught.message : String(caught)),
      );
    await run.started;
    const store = await run.store();
    const [runId = ''] = await store.records.list();
    const before = await store.records.read(runId);
    const thread = { configurable: { thread_id: runId } };
    const checkpoint = await store.checkpointer.getTuple(thread);

    run.pass(3 * minute);
    expect(
      await store.records.lease(runId, {
        holder: 'another step',
        now: run.now(),
        until: run.now() + 2 * minute,
      }),
    ).toBe(undefined);
    run.open();

    expect(await answer).toMatch(/no longer holds the lease of the run/u);
    expect(await store.records.read(runId)).toEqual(before);
    expect((await store.checkpointer.getTuple(thread))?.checkpoint.id).toBe(
      checkpoint?.checkpoint.id ?? '',
    );
    await store.close();
  });
});

/** The holder of run `runId`'s lease, read as another step would be refused naming it. */
async function holderOf(
  store: Awaited<ReturnType<ReturnType<typeof createHostRunStores>['open']>>,
  runId: string,
): Promise<string | undefined> {
  const taken = await store.records.lease(runId, { holder: 'probe', now: 0, until: 0 });
  return taken?.heldBy;
}

test('[p20] an accepted stop survives a checkpoint and a fresh holder finalizes it before dispatch', async () => {
  const run = open();
  const step = run.engine
    .start(run.workflow, {}, { inputs: {}, env: run.env, state: 'run.sqlite' })
    .catch((cause: unknown) => cause);
  await run.started;
  const store = await run.store();
  const [runId = ''] = await store.records.list();
  const holder = (await holderOf(store, runId)) ?? '';
  const checkpoint = await store.records.read(runId);
  if (checkpoint === undefined) throw new Error('missing run');
  try {
    await run.engine.cancel(run.workflow, {}, run.env, 'run.sqlite', 'owner stopped the build');
    await store.records.replace(runId, checkpoint.record, checkpoint.revision, holder);
    const request = await store.records.stopRequest(runId);
    expect(request?.reason).toBe('owner stopped the build');
    expect(
      await store.records.dispatch(runId, holder, () => {
        throw new Error('a cancelled holder dispatched');
      }),
    ).toEqual(request);
    run.pass(3 * minute);
    expect(await refusalOf(run.engine.next(run.workflow, {}, run.env, 'run.sqlite'))).toContain(
      'owner stopped the build',
    );
    const finalized = await store.records.read(runId);
    expect(finalized?.record).toMatchObject({ ended: { ...request, by: run.env.actor } });
    run.open();
    expect(await step).toBeInstanceOf(Error);
    expect(await store.records.read(runId)).toEqual(finalized);
  } finally {
    run.open();
    await step;
    await store.close();
  }
});

test.each(['at expiry', 'past expiry', 'replaced', 'stop requested'] as const)(
  '[p20] dispatch at the lease boundary with the holder %s',
  async (condition) => {
    const run = open();
    const store = await run.store();
    const runId = 'boundary';
    const records = store.records;
    let dispatches = 0;
    try {
      await records.create(runId, {});
      const completion = holdingLease(
        {
          records,
          clock: { now: () => new Date(run.now()) },
          timers: run.timers.timers,
          ids: createCountingIds(),
        },
        runId,
        async ({ holder, dispatch }) => {
          run.pass(2 * minute);
          if (condition === 'past expiry') run.pass(1);
          if (condition === 'replaced') {
            await records.release(runId, holder);
            expect(
              await records.lease(runId, {
                holder: 'successor',
                now: run.now(),
                until: run.now() + minute,
              }),
            ).toBeUndefined();
          }
          if (condition === 'stop requested')
            await records.requestStop(runId, {
              at: new Date(run.now()).toISOString(),
              reason: 'owner stopped',
            });
          await dispatch(() => {
            dispatches += 1;
          });
          return 'dispatched';
        },
        { finalize: (_holder, request) => Promise.resolve(request.reason) },
      );
      if (condition === 'past expiry') await rejects(completion, /expired before dispatch/u);
      else if (condition === 'replaced') await rejects(completion, /no longer holds the lease/u);
      else
        expect(await completion).toBe(condition === 'at expiry' ? 'dispatched' : 'owner stopped');
      expect(dispatches).toBe(condition === 'at expiry' ? 1 : 0);
    } finally {
      await store.close();
    }
  },
);
