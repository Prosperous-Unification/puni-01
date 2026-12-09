import { afterEach, describe, expect, test } from 'bun:test';
import { rejects } from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Annotation, END, START, StateGraph } from '@langchain/langgraph';
import { type } from 'arktype';
import type { PuniProfileName } from '@puni-monorepo/shared-ports';
import type { PuniServiceCallEnv } from '@puni-monorepo/shared-service';
import {
  createHostRunStores,
  createCountingIds,
  createManualTimers,
  createPerformingHost,
  testEnv,
} from '@puni-monorepo/shared-testing';
import type { PuniGraphWorkflow } from './graph-description';
import { createGraphWorkflowEngine } from './graph-engine.feature';
import { createAgentTask, puniChannels, type PuniReplyVerdict, createTask } from './graph-tasks';
import { createSubgraphTask } from './graph-subgraph-task';
import { blockTask, PuniWorkflowRefused } from './failures';

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

const State = Annotation.Root({
  ...puniChannels,
  log: Annotation<string[]>({ reducer: (left, right) => [...left, ...right], default: () => [] }),
  verdict: Annotation<string>({ reducer: (_, next) => next, default: () => '' }),
});
type Shape = typeof State.State;
type Update = typeof State.Update;

/** A stand-in SDK: each call recorded with its env's actor, `failOnce` failing the next. */
function fakeSdk() {
  const calls: string[] = [];
  let failNext = false;
  return {
    calls,
    failOnce: () => {
      failNext = true;
    },
    say: (what: string, env: PuniServiceCallEnv) => {
      if (failNext) {
        failNext = false;
        return Promise.reject(new Error(`${what} failed`));
      }
      calls.push(`${what} by ${env.actor.id}`);
      return Promise.resolve(what);
    },
  };
}
type Sdk = ReturnType<typeof fakeSdk>;

const verdictOf = (reply: unknown): PuniReplyVerdict<Update> => {
  const verdict =
    typeof reply === 'object' && reply !== null && 'verdict' in reply ? String(reply.verdict) : '';
  if (verdict === 'banned') return { kind: 'refused', reason: 'the verdict banned is not allowed' };
  if (verdict === 'again') return { kind: 'again', nextInput: { round: 2 } };
  return { kind: 'accepted', update: { verdict } };
};

/**
 * init, then check and a person's review side by side, then report; `wording` changes the
 * description, the review's step title and its instructions.
 */
const shippingWorded = (
  wording = { description: '', title: 'QA', instructions: 'Review what init made.' },
): PuniGraphWorkflow<Sdk> => ({
  name: 'shipping',
  description: `Init, then check and review, then report.${wording.description}`,
  inputs: { name: { description: 'The name.' } },
  build: (sdk) =>
    new StateGraph(State)
      .addNode(
        ...createTask<Shape, Update>('init', {
          step: { code: 'dev', title: 'Dev' },
          run: async (state, env) => ({
            log: [await sdk.say(`init ${state.puniInputs['name'] ?? ''}`, env)],
          }),
        }),
      )
      .addNode(
        ...createTask<Shape, Update>('check', {
          run: async (_s, env) => ({ log: [await sdk.say('check', env)] }),
        }),
      )
      .addNode(
        ...createAgentTask<Shape, Update>('review', {
          performer: 'person',
          step: { code: 'qa', title: wording.title },
          instructions: wording.instructions,
          input: (state) => ({ made: state.log }),
          reply: {
            schema: type({ verdict: 'string' }),
            judge: (reply) => Promise.resolve(verdictOf(reply)),
          },
          then: 'report',
        }),
      )
      .addNode(
        ...createTask<Shape, Update>('report', {
          run: async (state, env) => ({ log: [await sdk.say(`report ${state.verdict}`, env)] }),
        }),
      )
      .addEdge(START, 'init')
      .addEdge('init', 'check')
      .addEdge('init', 'review')
      .addEdge('report', END),
});
const shipping = shippingWorded();

function open() {
  const root = mkdtempSync(join(tmpdir(), 'puni-graph-engine-'));
  directories.push(root);
  let tick = 0;
  const engine = createGraphWorkflowEngine({
    runStores: createHostRunStores(),
    clock: { now: () => new Date(Date.UTC(2031, 0, 1, 0, 0, tick++)) },
    timers: createManualTimers().timers,
    ids: createCountingIds(),
    ...createPerformingHost(),
  });
  const as = (id: string) => testEnv(root, { actor: { kind: 'person', id } });
  return { engine, env: as('ada'), as, sdk: fakeSdk() };
}

const refusal = (pattern: RegExp) => (caught: unknown) =>
  caught instanceof PuniWorkflowRefused && pattern.test(caught.message);

describe('the LangGraph engine', () => {
  test('[p10] [smoke] runs ready tasks, the independent ones in one step, then pauses at a hand-out', async () => {
    const { engine, env, sdk } = open();

    const answer = await engine.start(shipping, sdk, {
      inputs: { name: 'shop' },
      env,
      state: 'run.sqlite',
    });

    expect(sdk.calls).toEqual(['init shop by ada', 'check by ada']);
    expect(answer).toEqual({
      runId: expect.any(String) as string,
      status: 'needs_agent',
      tasks: [
        {
          task: 'review',
          attempt: 1,
          pause: expect.any(String) as string,
          performer: 'person',
          step: { code: 'qa', title: 'QA' },
          instructions: 'Review what init made.',
          input: { made: ['init shop'] },
          replySchema: {
            type: 'object',
            properties: { verdict: { type: 'string' } },
            required: ['verdict'],
          },
          workspace: env.workspace.root,
        },
      ],
    });
  });

  test('[p20] a reply to a task a person performs is refused from an agent', async () => {
    const { engine, env, sdk } = open();
    await engine.start(shipping, sdk, { inputs: { name: 'shop' }, env, state: 'run.sqlite' });
    const agent = testEnv(env.workspace.root, { actor: { kind: 'agent', id: 'bot' } });
    const submitted = engine.submit(shipping, sdk, agent, {
      state: 'run.sqlite',
      task: 'review',
      attempt: 1,
      reply: { verdict: 'ok' },
    });
    await rejects(
      submitted,
      refusal(/^the task review is a person's to answer, not the agent bot's$/u),
    );
  });

  test('[p30] a reply to a task a person performs is refused from another person than the one it was handed to', async () => {
    const { engine, env, as, sdk } = open();
    await engine.start(shipping, sdk, { inputs: { name: 'shop' }, env, state: 'run.sqlite' });
    const submitted = engine.submit(shipping, sdk, as('bob'), {
      state: 'run.sqlite',
      task: 'review',
      attempt: 1,
      reply: { verdict: 'ok' },
    });
    await rejects(
      submitted,
      refusal(/^the task review was handed to the person ada, not to bob$/u),
    );
  });

  test('[p10] [smoke] a refused reply ends its attempt failed and hands the task out again; an accepted one finishes the run', async () => {
    const { engine, env, sdk } = open();
    await engine.start(shipping, sdk, { inputs: { name: 'shop' }, env, state: 'run.sqlite' });

    const refused = await engine.submit(shipping, sdk, env, {
      state: 'run.sqlite',
      task: 'review',
      attempt: 1,
      reply: { verdict: 'banned' },
    });
    const done = await engine.submit(shipping, sdk, env, {
      state: 'run.sqlite',
      task: 'review',
      attempt: 2,
      reply: { verdict: 'ok' },
    });
    const report = await engine.report(shipping, sdk, env, 'run.sqlite');

    expect(refused).toMatchObject({
      status: 'needs_agent',
      tasks: [{ task: 'review', attempt: 2 }],
      refused: { task: 'review', reason: 'the verdict banned is not allowed' },
    });
    expect(done).toMatchObject({
      status: 'done',
      outputs: { verdict: 'ok', log: ['init shop', 'check', 'report ok'] },
    });
    expect(report.tasks.map(({ task, status }) => [task, status])).toEqual([
      ['init', 'done'],
      ['check', 'done'],
      ['review', 'done'],
      ['report', 'done'],
    ]);
    expect(
      report.tasks[2]?.attempts.map(({ number, outcome, actor, endedBy }) => [
        number,
        outcome,
        actor.id,
        endedBy?.id,
      ]),
    ).toEqual([
      [1, 'failed', 'ada', 'ada'],
      [2, 'succeeded', 'ada', 'ada'],
    ]);
  });

  test('[p20] a reply the judge takes as a round ends its attempt continued and hands it out with the next input', async () => {
    const { engine, env, sdk } = open();
    await engine.start(shipping, sdk, { inputs: { name: 'shop' }, env, state: 'run.sqlite' });

    const again = await engine.submit(shipping, sdk, env, {
      state: 'run.sqlite',
      task: 'review',
      reply: { verdict: 'again' },
    });
    const report = await engine.report(shipping, sdk, env, 'run.sqlite');

    expect(again).toMatchObject({
      status: 'needs_agent',
      tasks: [{ attempt: 2, input: { round: 2 } }],
    });
    expect(report.tasks[2]?.attempts.map((attempt) => attempt.outcome)).toEqual([
      'continued',
      undefined,
    ]);
  });

  test('[p20] a failing task ends its attempt failed, and the next step runs it again', async () => {
    const { engine, env, sdk } = open();
    sdk.failOnce();

    const failed = await engine.start(shipping, sdk, {
      inputs: { name: 'shop' },
      env,
      state: 'run.sqlite',
    });
    const resumed = await engine.next(shipping, sdk, env, 'run.sqlite');
    const report = await engine.report(shipping, sdk, env, 'run.sqlite');

    expect(failed).toMatchObject({
      status: 'failed',
      task: 'init',
      attempt: 1,
      reason: 'init shop failed',
    });
    expect(resumed).toMatchObject({ status: 'needs_agent' });
    expect(report.tasks[0]?.attempts.map((attempt) => attempt.outcome)).toEqual([
      'failed',
      'succeeded',
    ]);
  });

  test('[p30] a failing task answers beside the tickets ready in the same step', async () => {
    const { engine, env, sdk } = open();
    sdk.failOnce();
    const beside: PuniGraphWorkflow<Sdk> = {
      name: 'beside',
      description: 'A check that fails beside a question.',
      inputs: {},
      build: () =>
        new StateGraph(State)
          .addNode(
            ...createTask<Shape, Update>('check', {
              run: async (_s, env) => ({ log: [await sdk.say('check', env)] }),
            }),
          )
          .addNode(
            ...createAgentTask<Shape, Update>('ask', {
              performer: 'person',
              instructions: 'Say a verdict.',
              input: () => null,
              reply: {
                schema: type({ verdict: 'string' }),
                judge: (reply) => Promise.resolve(verdictOf(reply)),
              },
              then: END,
            }),
          )
          .addEdge(START, 'check')
          .addEdge(START, 'ask')
          .addEdge('check', END),
    };

    const failed = await engine.start(beside, sdk, { inputs: {}, env, state: 'run.sqlite' });

    expect(failed).toMatchObject({
      status: 'failed',
      task: 'check',
      attempt: 1,
      reason: 'check failed',
      tasks: [{ task: 'ask', attempt: 1, instructions: 'Say a verdict.' }],
    });
  });

  test('[p20] a step its caller stops keeps the attempts of the tasks it ended', async () => {
    const { engine, env, sdk } = open();
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let waiting: () => void = () => undefined;
    const reached = new Promise<void>((resolve) => {
      waiting = resolve;
    });
    const stopping: PuniGraphWorkflow<Sdk> = {
      name: 'stopping',
      description: 'A first task, then one that waits.',
      inputs: {},
      build: () =>
        new StateGraph(State)
          .addNode(
            ...createTask<Shape, Update>('first', { run: () => Promise.resolve({ log: ['1'] }) }),
          )
          .addNode(
            ...createTask<Shape, Update>('second', {
              run: async () => {
                waiting();
                await held;
                return { log: ['2'] };
              },
            }),
          )
          .addEdge(START, 'first')
          .addEdge('first', 'second')
          .addEdge('second', END),
    };
    const controller = new AbortController();

    const stopped = engine
      .start(stopping, sdk, { inputs: {}, env, state: 'run.sqlite', signal: controller.signal })
      .then(
        () => 'finished',
        (caught: unknown) => (caught instanceof Error ? caught.message : String(caught)),
      );
    await reached;
    controller.abort(new Error('the person stopped the step'));
    expect(await stopped).toMatch(/the person stopped the step/u);
    release();
    const report = await engine.report(stopping, sdk, env, 'run.sqlite');
    const done = await engine.next(stopping, sdk, env, 'run.sqlite');

    expect(
      report.tasks.map(({ task, attempts }) => [task, attempts.map((a) => a.outcome)]),
    ).toEqual([
      ['first', ['succeeded']],
      ['second', []],
    ]);
    expect(done).toMatchObject({ status: 'done', outputs: { log: ['1', '2'] } });
  });

  test('[p20] a cancelled run ends its open attempts cancelled and takes no further step', async () => {
    const { engine, env, sdk } = open();
    await engine.start(shipping, sdk, { inputs: { name: 'shop' }, env, state: 'run.sqlite' });

    await engine.cancel(shipping, sdk, env, 'run.sqlite', 'not needed any more');
    const report = await engine.report(shipping, sdk, env, 'run.sqlite');

    expect(report.ended).toMatchObject({ by: env.actor, reason: 'not needed any more' });
    expect(report.tasks.find((task) => task.task === 'review')).toMatchObject({
      status: 'cancelled',
      attempts: [{ number: 1, outcome: 'cancelled', reason: 'not needed any more' }],
    });
    const ended = refusal(/the run kept in .* was cancelled at .*: not needed any more/u);
    await rejects(engine.next(shipping, sdk, env, 'run.sqlite'), ended);
    await rejects(
      engine.submit(shipping, sdk, env, { state: 'run.sqlite', task: 'review', reply: {} }),
      ended,
    );
    await rejects(engine.cancel(shipping, sdk, env, 'run.sqlite', 'again'), ended);
  });

  test('[p20] a task that blocks ends its attempt blocked, and the next step tries it again', async () => {
    const { engine, env, sdk } = open();
    let cleared = false;
    const gated: PuniGraphWorkflow<Sdk> = {
      name: 'gated',
      description: 'A check a person clears.',
      inputs: {},
      build: () =>
        new StateGraph(State)
          .addNode(
            ...createTask<Shape, Update>('check', {
              run: () =>
                cleared ? Promise.resolve({ log: ['clean'] }) : blockTask('a person must sign'),
            }),
          )
          .addEdge(START, 'check')
          .addEdge('check', END),
    };

    const blocked = await engine.start(gated, sdk, { inputs: {}, env, state: 'run.sqlite' });
    const reading = (await engine.report(gated, sdk, env, 'run.sqlite')).tasks[0]?.status;
    cleared = true;
    const done = await engine.next(gated, sdk, env, 'run.sqlite');

    expect(blocked).toMatchObject({
      status: 'blocked',
      task: 'check',
      attempt: 1,
      reason: 'a person must sign',
    });
    expect(reading).toBe('blocked');
    expect(done).toMatchObject({ status: 'done', outputs: { log: ['clean'] } });
  });

  test('[p10] [smoke] a task whose visits are spent blocks the run, and each next step lets it finish as many more', async () => {
    const { engine, env, sdk } = open();
    const spinning: PuniGraphWorkflow<Sdk> = {
      name: 'spinning',
      description: 'A loop that ends after five turns.',
      inputs: {},
      build: () =>
        new StateGraph(State)
          .addNode(
            ...createTask<Shape, Update>('spin', {
              visits: 2,
              run: () => Promise.resolve({ log: ['spin'] }),
            }),
          )
          .addEdge(START, 'spin')
          .addConditionalEdges('spin', ({ log }) => (log.length < 5 ? 'spin' : END), ['spin', END]),
    };

    const first = await engine.start(spinning, sdk, { inputs: {}, env, state: 'run.sqlite' });
    const second = await engine.next(spinning, sdk, env, 'run.sqlite');
    const done = await engine.next(spinning, sdk, env, 'run.sqlite');

    expect(first).toMatchObject({
      status: 'blocked',
      task: 'spin',
      reason:
        'the task spin was finished 2 times, the most its visits allow until the next step, which lets it finish 2 more',
    });
    expect(second).toMatchObject({
      status: 'blocked',
      reason:
        'the task spin was finished 4 times, the most its visits allow until the next step, which lets it finish 2 more',
    });
    expect(done).toMatchObject({ status: 'done', outputs: { log: Array(5).fill('spin') } });
  });

  test('[p20] keeps the run identity, subject and starter, and syncs its steps to the WBS once', async () => {
    const { engine, env, sdk } = open();
    const subject = { projectId: 'p', projectRevision: 1, workPackageId: 'wp', workItemId: 'wi' };
    await engine.start(shipping, sdk, {
      inputs: { name: 'shop' },
      env,
      state: 'run.sqlite',
      subject,
    });
    await engine.submit(shipping, sdk, env, {
      state: 'run.sqlite',
      task: 'review',
      reply: { verdict: 'ok' },
    });
    const batches: unknown[][] = [];
    const target = {
      readSteps: () =>
        Promise.resolve([
          { id: 's-dev', code: 'dev' },
          { id: 's-qa', code: 'qa' },
        ]),
      applyCommands: (_wp: string, commands: readonly unknown[]) => {
        batches.push([...commands]);
        return Promise.resolve();
      },
    };

    const first = await engine.syncToWbs(shipping, sdk, env, 'run.sqlite', target);
    const second = await engine.syncToWbs(shipping, sdk, env, 'run.sqlite', target);
    const report = await engine.report(shipping, sdk, env, 'run.sqlite');

    expect(report).toMatchObject({ subject, startedBy: { id: 'ada' }, workflow: 'shipping' });
    expect(first.commands.map((command) => command.kind)).toEqual([
      'startAttempt',
      'endAttempt',
      'setProgress',
      'startAttempt',
      'endAttempt',
      'setProgress',
    ]);
    expect([second.commands, batches.length]).toEqual([[], 1]);
    expect(await engine.workflowOf(env, 'run.sqlite')).toBe('shipping');
  });
});

describe('[p20] a run kept before its graph started', () => {
  test('starts from its inputs at the next step', async () => {
    const { engine, env, sdk } = open();
    await engine.start(shipping, sdk, { inputs: { name: 'x' }, env, state: 'run.sqlite' });
    const runStores = createHostRunStores();
    const started = await runStores.open({
      kind: 'sqlite',
      path: join(env.workspace.root, 'run.sqlite'),
    });
    const [runId = ''] = await started.records.list();
    const kept = await started.records.read(runId);
    await started.close();
    const bare = await runStores.open({
      kind: 'sqlite',
      path: join(env.workspace.root, 'bare.sqlite'),
    });
    await bare.records.create(runId, { ...(kept?.record as object), attempts: {}, paused: [] });
    await bare.close();
    sdk.calls.length = 0;

    const answer = await engine.next(shipping, sdk, env, 'bare.sqlite');

    expect(answer).toMatchObject({ status: 'needs_agent' });
    expect(sdk.calls).toEqual(['init x by ada', 'check by ada']);
  });
});

describe('[p20] the LangGraph engine refuses', () => {
  test('a second run in one store, and a step of another workflow', async () => {
    const { engine, env, sdk } = open();
    await engine.start(shipping, sdk, { inputs: { name: 'x' }, env, state: 'run.sqlite' });

    await rejects(
      engine.start(shipping, sdk, { inputs: { name: 'x' }, env, state: 'run.sqlite' }),
      refusal(/already keeps a run/u),
    );
    await rejects(
      engine.next({ ...shipping, name: 'other' }, sdk, env, 'run.sqlite'),
      refusal(/is a run of shipping, not other/u),
    );
  });

  test('the second of two runs started at once in one store', async () => {
    const { engine, env, sdk } = open();
    const begin = () =>
      engine.start(shipping, sdk, { inputs: { name: 'x' }, env, state: 'run.sqlite' });

    const started = await Promise.allSettled([begin(), begin()]);

    expect(started.map((one) => one.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(await engine.next(shipping, sdk, env, 'run.sqlite')).toMatchObject({
      status: 'needs_agent',
    });
  });

  test('a run whose workflow changed what it runs since it started, but not its wording', async () => {
    const { engine, env, sdk } = open();
    await engine.start(shipping, sdk, { inputs: { name: 'x' }, env, state: 'run.sqlite' });
    const reworded = shippingWorded({
      description: ' Reworded.',
      title: 'Quality',
      instructions: 'Review what init made, carefully.',
    });
    const rerouted: PuniGraphWorkflow<Sdk> = {
      ...shipping,
      inputs: { ...shipping.inputs, more: { description: 'One more.' } },
    };

    expect(await engine.next(reworded, sdk, env, 'run.sqlite')).toMatchObject({
      status: 'needs_agent',
    });
    expect((await engine.report(reworded, sdk, env, 'run.sqlite')).tasks).toHaveLength(4);
    await rejects(
      engine.next(rerouted, sdk, env, 'run.sqlite'),
      refusal(/changed since the run kept in .* started/u),
    );
    expect(
      await engine.submit(reworded, sdk, env, {
        state: 'run.sqlite',
        task: 'review',
        reply: { verdict: 'ok' },
      }),
    ).toMatchObject({ status: 'done' });
  });

  test('a run kept by a version 4 record, whose wording changed since it started', async () => {
    const { engine, env, sdk } = open();
    await engine.start(shipping, sdk, { inputs: { name: 'x' }, env, state: 'run.sqlite' });
    const store = await createHostRunStores().open({
      kind: 'sqlite',
      path: join(env.workspace.root, 'run.sqlite'),
    });
    const [runId = ''] = await store.records.list();
    const kept = await store.records.read(runId);
    const older = Object.fromEntries(
      Object.entries(kept?.record as Record<string, unknown>).filter(
        ([key]) => key !== 'runDigest',
      ),
    );
    await store.records.replace(runId, { ...older, version: 4 }, kept?.revision ?? 0);
    await store.close();
    const reworded = shippingWorded({ description: ' Reworded.', title: 'QA', instructions: '' });

    await rejects(
      engine.next(reworded, sdk, env, 'run.sqlite'),
      refusal(/changed since the run kept in .* started/u),
    );
    expect(await engine.next(shipping, sdk, env, 'run.sqlite')).toMatchObject({
      status: 'needs_agent',
    });
  });

  test('a paused run whose subgraph schema, pin, hint or revision changed, but not one whose instructions did', async () => {
    const holding = (
      spec: {
        instructions?: string;
        reply?: 'string' | 'number';
        pin?: 'perform';
        profileHint?: string;
      } = {},
      revision?: number,
    ): PuniGraphWorkflow<Sdk> => ({
      ...shipping,
      ...(revision === undefined ? {} : { revision }),
      build: () => {
        const child = new StateGraph(State)
          .addNode(
            ...createAgentTask<Shape, Update>('look', {
              instructions: spec.instructions ?? 'Look.',
              ...(spec.pin === undefined ? {} : { pin: spec.pin }),
              ...(spec.profileHint === undefined ? {} : { profileHint: spec.profileHint }),
              input: () => null,
              reply: {
                schema: type(spec.reply ?? 'string'),
                judge: () => Promise.resolve({ kind: 'accepted', update: { verdict: 'seen' } }),
              },
              then: END,
            }),
          )
          .addEdge(START, 'look');
        return new StateGraph(State)
          .addNode(
            ...createSubgraphTask<Shape, Update, object, Shape>('sub', {
              graph: child,
              input: () => ({}),
              output: ({ verdict }) => ({ verdict }),
            }),
          )
          .addEdge(START, 'sub')
          .addEdge('sub', END);
      },
    });
    const { engine, env, sdk } = open();
    await engine.start(holding(), sdk, { inputs: { name: 'x' }, env, state: 'run.sqlite' });
    const submission = { state: 'run.sqlite', task: 'look', reply: 'tea' };

    expect(
      await engine.next(holding({ instructions: 'Look again.' }), sdk, env, 'run.sqlite'),
    ).toMatchObject({ status: 'needs_agent' });
    for (const changed of [
      holding({ reply: 'number' }),
      holding({ pin: 'perform' }),
      holding({ profileHint: 'score' }),
      holding({}, 1),
    ]) {
      await rejects(
        engine.submit(changed, sdk, env, submission),
        refusal(/changed since the run kept in .* started/u),
      );
    }
    expect(await engine.submit(holding(), sdk, env, submission)).toMatchObject({ status: 'done' });
  });

  test('a stale reply, a task not waiting, and missing inputs', async () => {
    const { engine, env, sdk } = open();
    await engine.start(shipping, sdk, { inputs: { name: 'x' }, env, state: 'run.sqlite' });

    await rejects(
      engine.submit(shipping, sdk, env, {
        state: 'run.sqlite',
        task: 'review',
        attempt: 7,
        reply: { verdict: 'ok' },
      }),
      refusal(/attempt 7 of the task review, but attempt 1 is open; it is stale/u),
    );
    await rejects(
      engine.submit(shipping, sdk, env, { state: 'run.sqlite', task: 'check', reply: {} }),
      refusal(/the task check of this run is not waiting for a reply/u),
    );
    await rejects(
      engine.start(shipping, sdk, { inputs: {}, env, state: 'new.sqlite' }),
      refusal(/needs the input name/u),
    );
  });

  test('a reply to a pause that is no longer waiting', async () => {
    const { engine, env, sdk } = open();
    const started = await engine.start(shipping, sdk, {
      inputs: { name: 'x' },
      env,
      state: 'run.sqlite',
    });
    const first = started.status === 'needs_agent' ? started.tasks[0]?.pause : undefined;
    const reply = { state: 'run.sqlite', task: 'review', pause: first, reply: {} };

    const refused = await engine.submit(shipping, sdk, env, {
      ...reply,
      reply: { verdict: 'banned' },
    });
    const again = refused.status === 'needs_agent' ? refused.tasks[0]?.pause : undefined;

    expect(first).toEqual(expect.any(String) as string);
    expect(again).toEqual(expect.any(String) as string);
    expect(again).not.toBe(first);
    await rejects(
      engine.submit(shipping, sdk, env, { ...reply, reply: { verdict: 'ok' } }),
      refusal(
        /the reply is for a pause of the task review that is no longer waiting; it is stale/u,
      ),
    );
  });

  test('a run whose host profiles file cannot be used, keeping nothing in its store', async () => {
    const root = mkdtempSync(join(tmpdir(), 'puni-graph-engine-'));
    directories.push(root);
    const engine = createGraphWorkflowEngine({
      runStores: createHostRunStores(),
      clock: { now: () => new Date(Date.UTC(2031, 0, 1)) },
      timers: createManualTimers().timers,
      ids: createCountingIds(),
      ...createPerformingHost({
        configuration: { profiles: { profiles: {}, hints: { deep: 'gone' } } },
      }),
    });
    const env = testEnv(root);
    const start = {
      inputs: { name: 'x' },
      env,
      state: 'run.sqlite',
      profileChoice: { profile: 'brewer' as PuniProfileName, byHint: {} },
    };

    await rejects(engine.start(shipping, fakeSdk(), start), refusal(/hint deep maps to gone/u));
    const store = await createHostRunStores().open({
      kind: 'sqlite',
      path: join(root, 'run.sqlite'),
    });
    expect(await store.records.list()).toEqual([]);
    await store.close();
  });

  test('a step while another holds the run', async () => {
    const { engine, env, sdk } = open();
    const runStores = createHostRunStores();
    await engine.start(shipping, sdk, { inputs: { name: 'x' }, env, state: 'run.sqlite' });
    const store = await runStores.open({
      kind: 'sqlite',
      path: join(env.workspace.root, 'run.sqlite'),
    });
    const [runId = ''] = await store.records.list();
    await store.records.lease(runId, {
      holder: 'another step',
      now: Date.UTC(2031, 0, 1),
      until: Date.UTC(2031, 0, 2),
    });

    await rejects(
      engine.next(shipping, sdk, env, 'run.sqlite'),
      refusal(/another step holds the run .* until 2031-01-02/u),
    );
    await store.close();
  });
});
