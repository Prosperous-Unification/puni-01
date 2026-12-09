import { afterEach, describe, expect, test } from 'bun:test';
import { rejects } from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Annotation, END, START, StateGraph } from '@langchain/langgraph';
import { type } from 'arktype';
import {
  createHostRunStores,
  createCountingIds,
  createManualTimers,
  createMemoryPerformanceLog,
  createMemorySlots,
  createPerformingHost,
  type PuniPerformingHostOverrides,
  createRecordingStopper,
  testEnv,
  createWorkspaceSandboxes,
} from '@puni-monorepo/shared-testing';
import type {
  PuniAgentAdapter,
  PuniAgentAdapterEntry,
  PuniAdapterRoundRequest,
  PuniObservedLogin,
  PuniProfileName,
  PuniAdapterRoundOutcome,
  PuniSessionHandle,
} from './agent-port';
import type { PuniRunSandboxes } from './contract';
import type { PuniAgentTaskPerforming, PuniReplyVerdict } from './graph-tasks';
import type { PuniGraphWorkflow } from './graph-description';
import { createGraphWorkflowEngine } from './graph-engine.feature';
import { createAgentTask, puniChannels, createTask } from './graph-tasks';
import { attemptSpanIds } from './run-spans';
import { PuniWorkflowRefused } from './failures';

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

const State = Annotation.Root({
  ...puniChannels,
  text: Annotation<string>({ reducer: (_, next) => next, default: () => '' }),
  aside: Annotation<string>({ reducer: (_, next) => next, default: () => '' }),
});
type Shape = typeof State.State;
type Update = typeof State.Update;
interface Reply {
  readonly text: string;
}

/** A round the fake agent saw, as it saw it. */
interface SeenRound {
  readonly ask: PuniAdapterRoundRequest['ask'];
  readonly conversation: PuniAdapterRoundRequest['conversation'];
  readonly model: string;
}

/**
 * A fake agent adapter: `answer` decides each round's outcome from the rounds seen so far; every
 * round names the session `s-<n>` of its conversation, and the login is `login`.
 */
function fakeAdapter(
  answer: (
    round: PuniAdapterRoundRequest,
    seen: readonly SeenRound[],
    signal: AbortSignal,
  ) => Promise<PuniAdapterRoundOutcome>,
  login: PuniObservedLogin = { billing: 'subscription', method: 'claude.ai' },
) {
  const seen: SeenRound[] = [];
  const adapter: PuniAgentAdapter = {
    strategy: 'cli',
    agent: 'fake',
    continuation: 'chosenId',
    readSpec: (value) => ({ value: value as { strategy: string; agent: string } }),
    readModel: (value) =>
      typeof value === 'object' && value !== null && 'model' in value
        ? { value: { model: (value as { model: string }).model } }
        : { problem: 'names no model' },
    readPermissions: (tools) => ({ value: tools }),
    ambientNames: () => [],
    observeLogin: () => Promise.resolve({ kind: 'observed', login }),
    async performRound(round, signal) {
      if (round.conversation.kind === 'opening') {
        await round.rememberSession(`s-${round.conversation.id.slice(0, 4)}` as PuniSessionHandle);
      }
      const outcome = await answer(round, seen, signal);
      seen.push({
        ask: round.ask,
        conversation: round.conversation,
        model: round.profile.model.model,
      });
      return outcome;
    },
  };
  const entry: PuniAgentAdapterEntry = {
    strategy: adapter.strategy,
    agent: adapter.agent,
    load: () => Promise.resolve(adapter),
  };
  return { entry, seen };
}

const replied = (text: string): PuniAdapterRoundOutcome => ({
  kind: 'replied',
  reply: { text },
  receipt: { model: 'm-1', login: { billing: 'subscription', method: 'claude.ai' } },
});

const replySchema = type({ text: 'string' });

/** A workflow of one agent task, `write`, beside a run task, `side`, judged by `judge`. */
function writing(
  performing: PuniAgentTaskPerforming,
  judge: (reply: Reply) => PuniReplyVerdict<Update>,
): PuniGraphWorkflow<object> {
  return {
    name: 'writing',
    description: 'Write a text.',
    inputs: {},
    build: () =>
      new StateGraph(State)
        .addNode(
          ...createAgentTask<Shape, Update, typeof replySchema>('write', {
            ...performing,
            instructions: 'Write a text.',
            input: () => ({ topic: 'tea' }),
            reply: {
              schema: replySchema,
              judge: (reply) => Promise.resolve(judge(reply)),
            },
            then: END,
          }),
        )
        .addNode(
          ...createTask<Shape, Update>('side', { run: () => Promise.resolve({ aside: 'done' }) }),
        )
        .addEdge(START, 'write')
        .addEdge(START, 'side')
        .addEdge('side', END),
  };
}

const profiles = {
  profiles: {
    writer: { agent: { strategy: 'cli', agent: 'fake' }, model: { model: 'm-1' } },
    strict: {
      agent: { strategy: 'cli', agent: 'fake' },
      model: { model: 'm-2' },
      permissions: { subscriptionLogin: 'forbidden' },
    },
    ghost: { agent: { strategy: 'cli', agent: 'missing' }, model: { model: 'm-3' } },
  },
};

function open(
  adapter: PuniAgentAdapterEntry,
  configuration: Readonly<Record<string, unknown>> = { profiles },
  given: Omit<
    PuniPerformingHostOverrides<PuniAgentAdapterEntry>,
    'configuration' | 'agentAdapters'
  > = {},
) {
  const root = mkdtempSync(join(tmpdir(), 'puni-graph-perform-'));
  directories.push(root);
  const engine = createGraphWorkflowEngine({
    runStores: createHostRunStores(),
    clock: { now: () => new Date(Date.UTC(2031, 0, 1)) },
    timers: createManualTimers().timers,
    ids: createCountingIds(),
    ...createPerformingHost({ ...given, configuration, agentAdapters: [adapter] }),
  });
  const env = testEnv(root);
  const journal = async () => {
    const store = await createHostRunStores().open({
      kind: 'sqlite',
      path: join(root, 'run.sqlite'),
    });
    const [runId = ''] = await store.records.list();
    const rounds = await store.journal.list(runId);
    const record = await store.records.read(runId);
    await store.close();
    return { rounds, record: record?.record as Record<string, unknown> };
  };
  return { engine, env, journal };
}

const choose = (profile: string) => ({
  profileChoice: { profile: profile as PuniProfileName, byHint: {} },
});

describe('a run that performs its agent tasks', () => {
  test('[p10] performs a task with its profile and logs the round against the attempt', async () => {
    const fake = fakeAdapter(() => Promise.resolve(replied('green tea')));
    const { engine, env, journal } = open(fake.entry);

    const answer = await engine.start(
      writing({}, (reply) => ({ kind: 'accepted', update: { text: reply.text } })),
      {},
      {
        inputs: {},
        env,
        state: 'run.sqlite',
        ...choose('writer'),
      },
    );

    expect(answer).toMatchObject({ status: 'done', outputs: { text: 'green tea', aside: 'done' } });
    expect(fake.seen).toHaveLength(1);
    expect(fake.seen[0]).toMatchObject({ ask: { kind: 'task' }, model: 'm-1' });
    expect(fake.seen[0]?.conversation.kind).toBe('opening');
    const { rounds, record } = await journal();
    expect(rounds).toHaveLength(1);
    expect(rounds[0]?.entry).toMatchObject({
      decision: 'perform',
      task: 'write',
      host: env.host.id,
      actor: env.actor,
      profile: { name: 'writer', model: { model: 'm-1' } },
      session: expect.stringMatching(/^s-/u) as string,
      outcome: { kind: 'replied', receipt: { login: { billing: 'subscription' } } },
    });
    expect(record['version']).toBe(5);
    expect(record['attempts']).toMatchObject({
      write: [
        { outcome: 'succeeded', round: { executionKey: rounds[0]?.executionKey, tryNumber: 1 } },
      ],
    });
  });

  test("[p20] a round's session names its run, workflow, starter, host, task and profile", async () => {
    let session: Readonly<Record<string, string>> = {};
    const fake = fakeAdapter((round) => {
      session = round.session;
      return Promise.resolve(replied('green tea'));
    });
    const { engine, env } = open(fake.entry);

    const answer = await engine.start(
      writing({}, (reply) => ({ kind: 'accepted', update: { text: reply.text } })),
      {},
      { inputs: {}, env, state: 'run.sqlite', ...choose('writer') },
    );

    expect(session).toEqual({
      'puni.run.id': answer.runId,
      'puni.workflow.name': 'writing',
      'enduser.id': env.actor.id,
      'puni.started_by.kind': env.actor.kind,
      'puni.actor.id': env.actor.id,
      'puni.actor.kind': env.actor.kind,
      'host.name': env.host.id,
      'puni.task.name': 'write',
      'puni.task.execution_key': expect.any(String) as string,
      'puni.profile.name': 'writer',
      'puni.agent.name': 'fake',
      'puni.agent.strategy': 'cli',
      'gen_ai.request.model': 'm-1',
    });
  });

  test("[p20] a host's telemetry.json sends each round's telemetry to its collector, in the run's trace", async () => {
    let seen: PuniAdapterRoundRequest | undefined;
    const fake = fakeAdapter((round) => {
      seen = round;
      return Promise.resolve(replied('green tea'));
    });
    const { engine, env } = open(fake.entry, {
      profiles,
      telemetry: { endpoint: 'http://127.0.0.1:4318/' },
    });

    const answer = await engine.start(
      writing({}, (reply) => ({ kind: 'accepted', update: { text: reply.text } })),
      {},
      { inputs: {}, env, state: 'run.sqlite', ...choose('writer') },
    );

    expect(seen?.telemetry).toEqual({
      kind: 'on',
      endpoint: 'http://127.0.0.1:4318',
      traceparent: attemptSpanIds(answer.runId, seen?.executionKey ?? '').traceparent,
    });
  });

  test('[p20] a host without telemetry.json gives its rounds no telemetry', async () => {
    let seen: PuniAdapterRoundRequest | undefined;
    const fake = fakeAdapter((round) => {
      seen = round;
      return Promise.resolve(replied('green tea'));
    });
    const { engine, env } = open(fake.entry);

    await engine.start(
      writing({}, (reply) => ({ kind: 'accepted', update: { text: reply.text } })),
      {},
      { inputs: {}, env, state: 'run.sqlite', ...choose('writer') },
    );

    expect(seen?.telemetry).toEqual({ kind: 'off' });
  });

  test('[p20] a telemetry.json puni cannot use refuses the run, naming the file and its problem', async () => {
    const fake = fakeAdapter(() => Promise.resolve(replied('green tea')));
    const { engine, env } = open(fake.entry, { profiles, telemetry: { endpoint: 4318 } });

    const starting = engine.start(
      writing({}, (reply) => ({ kind: 'accepted', update: { text: reply.text } })),
      {},
      { inputs: {}, env, state: 'run.sqlite', ...choose('writer') },
    );

    await rejects(
      starting,
      (caught: unknown) =>
        caught instanceof PuniWorkflowRefused &&
        caught.message === "the host's telemetry.json cannot be used: its endpoint is not a string",
    );
  });

  test('[p20] what a round reports while it runs reaches the observer of its step', async () => {
    const fake = fakeAdapter((round) => {
      round.reportProgress({ kind: 'text', text: 'brewing' });
      return Promise.resolve(replied('green tea'));
    });
    const { engine, env } = open(fake.entry);
    const heard: unknown[] = [];

    await engine.start(
      writing({}, (reply) => ({ kind: 'accepted', update: { text: reply.text } })),
      {},
      {
        inputs: {},
        env,
        state: 'run.sqlite',
        ...choose('writer'),
        observe: (progress) => heard.push(progress),
      },
    );

    expect(heard).toEqual([{ task: 'write', kind: 'text', text: 'brewing' }]);
  });

  test('[p20] an adapter is given only the host variables it names, at its login and its round', async () => {
    const seen: Readonly<Record<string, string>>[] = [];
    const fake = fakeAdapter((round) => {
      seen.push(round.ambient);
      return Promise.resolve(replied('green tea'));
    });
    const loaded = await fake.entry.load();
    const naming: PuniAgentAdapter = {
      ...loaded,
      ambientNames: () => ['FAKE_HOME', 'FAKE_UNSET'],
      observeLogin: (profile, ambient) => {
        seen.push(ambient);
        return loaded.observeLogin(profile, ambient);
      },
    };
    const { engine, env } = open(
      { ...fake.entry, load: () => Promise.resolve(naming) },
      { profiles },
      { ambient: { FAKE_HOME: '/home/fake', OTHER_TOKEN: 'not for the agent' } },
    );

    await engine.start(
      writing({}, (reply) => ({ kind: 'accepted', update: { text: reply.text } })),
      {},
      { inputs: {}, env, state: 'run.sqlite', ...choose('writer') },
    );

    expect(seen).toEqual([{ FAKE_HOME: '/home/fake' }, { FAKE_HOME: '/home/fake' }]);
  });

  test('[p20] a refused reply is asked again in the same session with the reason and that reply', async () => {
    const fake = fakeAdapter((round) =>
      Promise.resolve(replied(round.ask.kind === 'refusal' ? 'oolong' : 'coffee')),
    );
    const { engine, env } = open(fake.entry);

    const answer = await engine.start(
      writing({}, (reply) =>
        reply.text === 'coffee'
          ? { kind: 'refused', reason: 'coffee is not tea' }
          : { kind: 'accepted', update: { text: reply.text } },
      ),
      {},
      { inputs: {}, env, state: 'run.sqlite', ...choose('writer') },
    );

    expect(answer).toMatchObject({ status: 'done', outputs: { text: 'oolong' } });
    const [first, second] = fake.seen;
    expect(second?.ask).toEqual({
      kind: 'refusal',
      reason: 'coffee is not tea',
      reply: JSON.stringify({ text: 'coffee' }),
    });
    expect(second?.conversation.kind).toBe('continuing');
    expect(String(second?.conversation.id)).toBe(String(first?.conversation.id));
  });

  test('[p20] a round whose reply was kept is not performed again when its task runs again', async () => {
    let judged = 0;
    const fake = fakeAdapter(() => Promise.resolve(replied('green tea')));
    const { engine, env } = open(fake.entry);
    const workflow = writing({}, (reply) => {
      judged += 1;
      if (judged === 1) throw new Error('the judge fell over');
      return { kind: 'accepted', update: { text: reply.text } };
    });

    const failed = await engine.start(
      workflow,
      {},
      { inputs: {}, env, state: 'run.sqlite', ...choose('writer') },
    );
    const done = await engine.next(workflow, {}, env, 'run.sqlite');

    expect(failed).toMatchObject({
      status: 'failed',
      task: 'write',
      reason: 'the judge fell over',
    });
    expect(done).toMatchObject({ status: 'done', outputs: { text: 'green tea' } });
    expect(fake.seen).toHaveLength(1);
  });

  test('[p20] after its refusals run out, a task is handed out with the last reason; pinned to perform, it fails', async () => {
    const fake = fakeAdapter(() => Promise.resolve(replied('coffee')));
    const refuse = (): PuniReplyVerdict<Update> => ({ kind: 'refused', reason: 'not tea' });
    const handed = open(fake.entry);
    const pinned = open(fakeAdapter(() => Promise.resolve(replied('coffee'))).entry);

    const out = await handed.engine.start(
      writing({}, refuse),
      {},
      {
        inputs: {},
        env: handed.env,
        state: 'run.sqlite',
        ...choose('writer'),
      },
    );
    const failed = await pinned.engine.start(
      writing({ pin: 'perform' }, refuse),
      {},
      {
        inputs: {},
        env: pinned.env,
        state: 'run.sqlite',
        ...choose('writer'),
      },
    );

    expect(fake.seen).toHaveLength(3);
    expect(out).toMatchObject({
      status: 'needs_agent',
      tasks: [{ task: 'write', refusal: 'not tea' }],
    });
    expect(failed).toMatchObject({
      status: 'failed',
      task: 'write',
      reason: "the agent's reply was refused 3 times in a row: not tea",
    });
  });

  test('[p20] a round that runs out of time ends its attempt timed out, and the next step tries again', async () => {
    let calls = 0;
    const fake = fakeAdapter(async (_round, _seen, signal) => {
      calls += 1;
      if (calls > 1) return replied('green tea');
      await new Promise((resolve) => {
        signal.addEventListener('abort', resolve);
      });
      return { kind: 'cancelled' };
    });
    const hasty = {
      profiles: {
        writer: {
          agent: { strategy: 'cli', agent: 'fake' },
          model: { model: 'm-1' },
          limits: { roundTimeoutMs: 5 },
        },
      },
    };
    const { engine, env, journal } = open(fake.entry, { profiles: hasty });
    const workflow = writing({}, (reply) => ({ kind: 'accepted', update: { text: reply.text } }));

    const failed = await engine.start(
      workflow,
      {},
      {
        inputs: {},
        env,
        state: 'run.sqlite',
        ...choose('writer'),
      },
    );
    const done = await engine.next(workflow, {}, env, 'run.sqlite');

    expect(failed).toMatchObject({
      status: 'failed',
      task: 'write',
      reason: 'the round ran out of time after 5 ms',
    });
    expect(done).toMatchObject({ status: 'done', outputs: { text: 'green tea' } });
    const { record } = await journal();
    expect(record['attempts']).toMatchObject({
      write: [{ outcome: 'timed_out' }, { outcome: 'succeeded' }],
    });
  });

  test('[p20] a task pinned to be handed out is never performed; a run without a profile hands tasks out', async () => {
    const fake = fakeAdapter(() => Promise.resolve(replied('green tea')));
    const pinned = open(fake.entry);
    const unchosen = open(fake.entry);
    const accept = (reply: Reply): PuniReplyVerdict<Update> => ({
      kind: 'accepted',
      update: { text: reply.text },
    });

    const handOut = await pinned.engine.start(
      writing({ pin: 'handOut' }, accept),
      {},
      {
        inputs: {},
        env: pinned.env,
        state: 'run.sqlite',
        ...choose('writer'),
      },
    );
    const plain = await unchosen.engine.start(
      writing({}, accept),
      {},
      {
        inputs: {},
        env: unchosen.env,
        state: 'run.sqlite',
      },
    );

    expect(handOut).toMatchObject({ status: 'needs_agent', tasks: [{ task: 'write' }] });
    expect(plain).toMatchObject({ status: 'needs_agent', tasks: [{ task: 'write' }] });
    expect(fake.seen).toHaveLength(0);
    expect((await pinned.journal()).rounds.map((round) => round.entry)).toMatchObject([
      { decision: 'handOut', task: 'write' },
    ]);
  });

  test('[p20] a task that cannot be performed is blocked naming why, and the tasks beside it go on', async () => {
    const fake = fakeAdapter(() => Promise.resolve(replied('green tea')));
    const accept = (reply: Reply): PuniReplyVerdict<Update> => ({
      kind: 'accepted',
      update: { text: reply.text },
    });
    const cases = [
      {
        performing: { pin: 'perform' } as const,
        choice: {},
        impediment: {
          kind: 'profile',
          problem: 'the task is pinned to be performed, and the run chose no profile',
        },
      },
      {
        performing: {},
        choice: choose('strict'),
        impediment: { kind: 'permission', permission: 'subscriptionLogin' },
      },
      {
        performing: {},
        choice: choose('ghost'),
        impediment: { kind: 'adapter', strategy: 'cli', agent: 'missing' },
      },
      {
        performing: {},
        choice: choose('nobody'),
        impediment: { kind: 'profile', problem: 'the profile nobody is not one the host names' },
      },
    ];
    for (const { performing, choice, impediment } of cases) {
      const { engine, env, journal } = open(fake.entry);

      const answer = await engine.start(
        writing(performing, accept),
        {},
        {
          inputs: {},
          env,
          state: 'run.sqlite',
          ...choice,
        },
      );

      expect(answer).toMatchObject({ status: 'blocked', task: 'write', impediment });
      const { record } = await journal();
      expect(record['attempts']).toMatchObject({
        side: [{ outcome: 'succeeded' }],
        write: [{ outcome: 'blocked', impediment }],
      });
    }
    expect(fake.seen).toHaveLength(0);
  });

  test('[p20] a blocked task runs again on the next step, with the profile the run then chose', async () => {
    const fake = fakeAdapter(() => Promise.resolve(replied('green tea')));
    const { engine, env, journal } = open(fake.entry);
    const workflow = writing({ pin: 'perform' }, (reply) => ({
      kind: 'accepted',
      update: { text: reply.text },
    }));

    const blocked = await engine.start(workflow, {}, { inputs: {}, env, state: 'run.sqlite' });
    const done = await engine.next(workflow, {}, env, 'run.sqlite', choose('writer'));

    expect(blocked).toMatchObject({ status: 'blocked', task: 'write' });
    expect(done).toMatchObject({ status: 'done', outputs: { text: 'green tea' } });
    const { record } = await journal();
    expect(record['profileChanges']).toEqual([
      { at: '2031-01-01T00:00:00.000Z', by: env.actor, choice: { profile: 'writer', byHint: {} } },
    ]);
  });

  test('[p30] a round cut short by a lost step is adopted by the next step and asked for its final reply', async () => {
    let calls = 0;
    const fake = fakeAdapter(async (_round, _seen, signal) => {
      calls += 1;
      if (calls === 1) {
        await new Promise((resolve) => {
          signal.addEventListener('abort', resolve);
        });
        return { kind: 'cancelled' };
      }
      return replied('green tea');
    });
    const { engine, env } = open(fake.entry);
    const workflow = writing({}, (reply) => ({ kind: 'accepted', update: { text: reply.text } }));
    const controller = new AbortController();

    const first = engine
      .start(
        workflow,
        {},
        {
          inputs: {},
          env,
          state: 'run.sqlite',
          ...choose('writer'),
          observe: () => undefined,
          signal: controller.signal,
        },
      )
      .then(
        () => 'finished',
        (caught: unknown) => (caught instanceof Error ? caught.message : String(caught)),
      );
    await Bun.sleep(50);
    controller.abort(new Error('the person stopped the step'));
    const stopped = await first;
    const done = await engine.next(workflow, {}, env, 'run.sqlite');

    expect(stopped).toMatch(/the person stopped the step/u);
    expect(done).toMatchObject({ status: 'done', outputs: { text: 'green tea' } });
    expect(fake.seen.map((round) => round.ask)).toEqual([{ kind: 'task' }, { kind: 'unfinished' }]);
  });

  test('[p20] a run given a profile works in its sandbox from then on, and keeps where it is', async () => {
    const fake = fakeAdapter(() => Promise.resolve(replied('green tea')));
    const sandboxes = createWorkspaceSandboxes();
    const opened: string[] = [];
    const { engine, env, journal } = open(
      fake.entry,
      { profiles },
      {
        runSandboxes: {
          ...sandboxes,
          open: (request) => {
            opened.push(request.kind);
            return Promise.resolve({
              kind: request.kind,
              directory: `${request.root}/sandbox`,
              baseCommit: 'abc',
              branch: 'puni/runs/r',
              environment: { GIT_CONFIG_COUNT: '0' },
            });
          },
        },
      },
    );
    const directories: string[] = [];
    const workflow = writing({ pin: 'handOut' }, (reply) => ({
      kind: 'accepted',
      update: { text: reply.text },
    }));

    const handed = await engine.start(
      workflow,
      {},
      {
        inputs: {},
        env,
        state: 'run.sqlite',
        sandbox: 'workspace',
        ...choose('writer'),
      },
    );
    if (handed.status === 'needs_agent') directories.push(handed.tasks[0]?.workspace ?? '');

    expect(opened).toEqual(['workspace']);
    expect(directories).toEqual([`${env.workspace.root}/sandbox`]);
    expect((await journal()).record['sandbox']).toEqual({
      kind: 'workspace',
      directory: `${env.workspace.root}/sandbox`,
      baseCommit: 'abc',
      branch: 'puni/runs/r',
    });
  });

  test('[p20] a sandbox that cannot be opened refuses the step naming why', async () => {
    const fake = fakeAdapter(() => Promise.resolve(replied('green tea')));
    const { engine, env } = open(
      fake.entry,
      { profiles },
      {
        runSandboxes: {
          ...createWorkspaceSandboxes(),
          open: () => Promise.reject(new Error('the workspace is not a git repository')),
        },
      },
    );

    const refused = await engine
      .start(
        writing({}, (reply) => ({ kind: 'accepted', update: { text: reply.text } })),
        {},
        {
          inputs: {},
          env,
          state: 'run.sqlite',
          ...choose('writer'),
        },
      )
      .then(
        () => '',
        (caught: unknown) => (caught instanceof Error ? caught.message : ''),
      );

    expect(refused).toBe(
      "the run's worktree sandbox cannot be opened: the workspace is not a git repository",
    );
    expect(fake.seen).toHaveLength(0);
  });

  test('[p20] a round that pushes what its profile forbids fails naming the push, and every round is logged', async () => {
    const fake = fakeAdapter(() => Promise.resolve(replied('green tea')));
    const log = createMemoryPerformanceLog();
    const push = { remote: 'origin', ref: 'refs/heads/puni/runs/r', to: 'def' };
    const { engine, env, journal } = open(
      fake.entry,
      {
        profiles: {
          profiles: {
            ...profiles.profiles,
            careful: {
              agent: { strategy: 'cli', agent: 'fake' },
              model: { model: 'm-4' },
              permissions: { push: 'forbidden' },
            },
          },
        },
      },
      {
        performanceLog: log,
        runSandboxes: {
          ...createWorkspaceSandboxes(),
          remoteTips: () =>
            Promise.resolve({ origin: { url: 'origin.git', tips: { 'refs/heads/main': 'abc' } } }),
          pushesSince: () => Promise.resolve([push]),
          pullRequestsFor: () => Promise.resolve(undefined),
        },
      },
    );

    const failed = await engine.start(
      writing({}, (reply) => ({ kind: 'accepted', update: { text: reply.text } })),
      {},
      { inputs: {}, env, state: 'run.sqlite', ...choose('careful') },
    );

    expect(failed).toMatchObject({
      status: 'failed',
      task: 'write',
      reason: 'the round pushed origin refs/heads/puni/runs/r, which its profile forbids',
    });
    expect((await journal()).rounds[0]?.entry).toMatchObject({
      remoteTips: { origin: { url: 'origin.git', tips: { 'refs/heads/main': 'abc' } } },
      pushes: [push],
      pullRequests: 'unobserved',
    });
    expect(log.lines.map((line) => line['event'])).toEqual(['began', 'ended']);
    expect(log.lines[0]).toMatchObject({
      task: 'write',
      profile: 'careful',
      credential: 'hostLogin',
      login: { billing: 'subscription', method: 'claude.ai' },
    });
    expect(log.lines[1]).toMatchObject({
      task: 'write',
      profile: 'careful',
      strategy: 'cli',
      agent: 'fake',
      model: 'm-4',
      outcome: 'failed',
      login: { billing: 'subscription', method: 'claude.ai' },
      pushes: [push],
      pullRequests: 'unobserved',
    });
  });

  test('[p20] cancelling a run stops the process of a round it left running', async () => {
    const stopper = createRecordingStopper();
    let remembered: () => void = () => undefined;
    const running = new Promise<void>((resolve) => {
      remembered = resolve;
    });
    const fake = fakeAdapter(async (round, _seen, signal) => {
      await round.rememberProcess(4242);
      remembered();
      await new Promise((resolve) => {
        signal.addEventListener('abort', resolve);
      });
      return { kind: 'cancelled' };
    });
    const { engine, env } = open(fake.entry, { profiles }, { processStopper: stopper });
    const workflow = writing({}, (reply) => ({ kind: 'accepted', update: { text: reply.text } }));
    const controller = new AbortController();

    const stopped = engine
      .start(
        workflow,
        {},
        {
          inputs: {},
          env,
          state: 'run.sqlite',
          ...choose('writer'),
          signal: controller.signal,
        },
      )
      .then(
        () => 'finished',
        (caught: unknown) => (caught instanceof Error ? caught.message : ''),
      );
    await running;
    controller.abort(new Error('stopped'));
    await stopped;
    await engine.cancel(workflow, {}, env, 'run.sqlite', 'not needed');

    expect(stopper.stopped).toEqual([[4242, 'started 4242']]);
  });

  test('[p20] cancelling a run that works in a worktree removes the worktree', async () => {
    const fake = fakeAdapter(() => Promise.resolve(replied('green tea')));
    const closed: { readonly runId: string; readonly root: string }[] = [];
    const { engine, env, journal } = open(
      fake.entry,
      { profiles },
      {
        runSandboxes: {
          ...createWorkspaceSandboxes(),
          open: (request) =>
            Promise.resolve({
              kind: request.kind,
              directory: `${request.root}/sandbox`,
              openedFrom: request.root,
              environment: {},
            }),
          close: (request) => {
            closed.push(request);
            return Promise.resolve();
          },
        },
      },
    );
    const workflow = writing({ pin: 'handOut' }, (reply) => ({
      kind: 'accepted',
      update: { text: reply.text },
    }));
    await engine.start(
      workflow,
      {},
      { inputs: {}, env, state: 'run.sqlite', sandbox: 'worktree', ...choose('writer') },
    );

    await engine.cancel(workflow, {}, env, 'run.sqlite', 'not needed');

    const { record } = await journal();
    expect(closed).toEqual([{ runId: String(record['runId']), root: env.workspace.root }]);
  });

  test('[p20] a run that works in a worktree and ends done removes its worktree, keeping work only its branch holds', async () => {
    const fake = fakeAdapter(() => Promise.resolve(replied('green tea')));
    const closed: Parameters<PuniRunSandboxes['close']>[0][] = [];
    const { engine, env, journal } = open(
      fake.entry,
      { profiles },
      {
        runSandboxes: {
          ...createWorkspaceSandboxes(),
          open: (request) =>
            Promise.resolve({
              kind: request.kind,
              directory: `${request.root}/sandbox`,
              openedFrom: request.root,
              environment: {},
            }),
          close: (request) => {
            closed.push(request);
            return Promise.resolve();
          },
        },
      },
    );
    const workflow = writing({ pin: 'perform' }, (reply) => ({
      kind: 'accepted',
      update: { text: reply.text },
    }));

    const answer = await engine.start(
      workflow,
      {},
      { inputs: {}, env, state: 'run.sqlite', sandbox: 'worktree', ...choose('writer') },
    );

    const { record } = await journal();
    expect(answer).toMatchObject({ status: 'done' });
    expect(closed).toEqual([
      { runId: String(record['runId']), root: env.workspace.root, keepWork: true },
    ]);
  });

  test('[p30] a round waits for a slot of its login, and an adopted round has its process stopped first', async () => {
    const slots = createMemorySlots();
    const stopper = createRecordingStopper();
    let calls = 0;
    const fake = fakeAdapter(async (round, _seen, signal) => {
      calls += 1;
      if (calls === 1) {
        await round.rememberProcess(4242);
        await new Promise((resolve) => {
          signal.addEventListener('abort', resolve);
        });
        return { kind: 'cancelled' };
      }
      return replied('green tea');
    });
    const { engine, env } = open(
      fake.entry,
      { profiles },
      { roundSlots: slots, processStopper: stopper },
    );
    const workflow = writing({}, (reply) => ({ kind: 'accepted', update: { text: reply.text } }));
    const now = Date.UTC(2031, 0, 1);
    expect(
      await slots.acquire('cli/fake', {
        limit: 1,
        holder: 'another run',
        now,
        until: now + 60_000,
      }),
    ).toBe(true);
    const controller = new AbortController();

    const waiting = engine
      .start(
        workflow,
        {},
        {
          inputs: {},
          env,
          state: 'run.sqlite',
          ...choose('writer'),
          signal: controller.signal,
        },
      )
      .then(
        () => 'finished',
        (caught: unknown) => (caught instanceof Error ? caught.message : ''),
      );
    await Bun.sleep(100);
    expect(calls).toBe(0);
    await slots.release('cli/fake', 'another run');
    for (let wait = 0; wait < 60 && calls === 0; wait += 1) await Bun.sleep(50);
    controller.abort(new Error('stopped'));
    await waiting;
    const done = await engine.next(workflow, {}, env, 'run.sqlite');

    expect(done).toMatchObject({ status: 'done' });
    expect(stopper.stopped).toEqual([[4242, 'started 4242']]);
  });

  test('[p30] a round blocked by its profile is decided again: another profile performs it, no profile hands it out', async () => {
    const fake = fakeAdapter(() => Promise.resolve(replied('green tea')));
    const accept = (reply: Reply): PuniReplyVerdict<Update> => ({
      kind: 'accepted',
      update: { text: reply.text },
    });
    const changed = open(fake.entry);
    const dropped = open(fake.entry);

    const blocked = await changed.engine.start(
      writing({}, accept),
      {},
      {
        inputs: {},
        env: changed.env,
        state: 'run.sqlite',
        ...choose('strict'),
      },
    );
    const performed = await changed.engine.next(
      writing({}, accept),
      {},
      changed.env,
      'run.sqlite',
      choose('writer'),
    );
    await dropped.engine.start(
      writing({}, accept),
      {},
      {
        inputs: {},
        env: dropped.env,
        state: 'run.sqlite',
        ...choose('strict'),
      },
    );
    const handed = await dropped.engine.next(writing({}, accept), {}, dropped.env, 'run.sqlite', {
      profileChoice: null,
    });

    expect(blocked).toMatchObject({ status: 'blocked', impediment: { kind: 'permission' } });
    expect(performed).toMatchObject({ status: 'done', outputs: { text: 'green tea' } });
    expect(handed).toMatchObject({ status: 'needs_agent', tasks: [{ task: 'write' }] });
    expect((await changed.journal()).rounds.map((round) => round.entry)).toMatchObject([
      { decision: 'perform', profile: { name: 'strict' }, outcome: { kind: 'blocked' } },
      { decision: 'perform', profile: { name: 'writer' }, outcome: { kind: 'replied' } },
    ]);
  });

  test('[p30] a round stopped before its agent named a session is asked the task again, not told to finish', async () => {
    let calls = 0;
    const asks: unknown[] = [];
    const quiet: PuniAgentAdapterEntry = {
      strategy: 'cli',
      agent: 'fake',
      load: () =>
        Promise.resolve({
          ...fakeAdapter(() => Promise.resolve(replied('x'))).entry,
          strategy: 'cli',
          agent: 'fake',
          continuation: 'reportedId',
          readSpec: (value: unknown) => ({ value: value as { strategy: string; agent: string } }),
          readModel: () => ({ value: { model: 'm-1' } }),
          readPermissions: (tools) => ({ value: tools }),
          ambientNames: () => [],
          observeLogin: () =>
            Promise.resolve({ kind: 'observed', login: { billing: 'metered', method: 'key' } }),
          async performRound(round, signal) {
            calls += 1;
            asks.push({ ask: round.ask.kind, conversation: round.conversation.kind });
            if (calls === 1) {
              await new Promise((resolve) => {
                signal.addEventListener('abort', resolve);
              });
              return { kind: 'cancelled' };
            }
            return replied('green tea');
          },
        }),
    };
    const { engine, env } = open(quiet);
    const workflow = writing({}, (reply) => ({ kind: 'accepted', update: { text: reply.text } }));
    const controller = new AbortController();

    const first = engine
      .start(
        workflow,
        {},
        { inputs: {}, env, state: 'run.sqlite', ...choose('writer'), signal: controller.signal },
      )
      .then(
        () => 'finished',
        () => 'stopped',
      );
    await Bun.sleep(50);
    controller.abort(new Error('stopped'));
    await first;
    const done = await engine.next(workflow, {}, env, 'run.sqlite');

    expect(done).toMatchObject({ status: 'done' });
    expect(asks).toEqual([
      { ask: 'task', conversation: 'opening' },
      { ask: 'task', conversation: 'opening' },
    ]);
  });

  test('[p20] a task its judge takes through many rounds settles in one step', async () => {
    let judged = 0;
    const fake = fakeAdapter(() => Promise.resolve(replied('green tea')));
    const { engine, env } = open(fake.entry);

    const done = await engine.start(
      writing({}, (reply) => {
        judged += 1;
        return judged < 30
          ? { kind: 'again', nextInput: { round: judged } }
          : { kind: 'accepted', update: { text: reply.text } };
      }),
      {},
      { inputs: {}, env, state: 'run.sqlite', ...choose('writer') },
    );

    expect(done).toMatchObject({ status: 'done', outputs: { text: 'green tea' } });
    expect(fake.seen).toHaveLength(30);
  });
});
