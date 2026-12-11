import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Annotation, END, START, StateGraph } from '@langchain/langgraph';
import { type } from 'arktype';
import {
  createHostRunStores,
  createCountingIds,
  createManualTimers,
  createPerformingHost,
  testEnv,
} from '@puni-monorepo/shared-testing';
import type {
  PuniAgentAdapter,
  PuniAgentAdapterEntry,
  PuniAdapterRoundRequest,
  PuniProfileHint,
  PuniProfileName,
  PuniAdapterRoundOutcome,
} from './agent-port';
import type { PuniTreeDifference } from './contract';
import type { PuniGraphWorkflow } from './graph-description';
import { createGraphWorkflowEngine } from './graph-engine.feature';
import {
  type PuniTaskRoundRequest,
  type PuniTaskRoundResult,
  createRoundsTask,
} from './graph-rounds';
import { createAgentTask, type PuniAgentTaskPerforming, puniChannels } from './graph-tasks';
import type { PuniVisitWorkspace } from './visit-workspace';

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

const State = Annotation.Root({
  ...puniChannels,
  text: Annotation<string>({ reducer: (_, next) => next, default: () => '' }),
});
type Shape = typeof State.State;
type Update = typeof State.Update;

const replySchema = type({ text: 'string' });

/** A fake agent adapter that answers each round by `answer`, and keeps every round it was given; it declares `confines` only when `confinement` is `declared`. */
function fakeAdapter(
  answer: (round: PuniAdapterRoundRequest) => PuniAdapterRoundOutcome,
  { confinement = 'undeclared' }: { readonly confinement?: 'declared' | 'undeclared' } = {},
) {
  const rounds: PuniAdapterRoundRequest[] = [];
  const adapter: PuniAgentAdapter = {
    strategy: 'cli',
    agent: 'fake',
    continuation: 'chosenId',
    ...(confinement === 'declared' ? { confines: true as const } : {}),
    readSpec: (value) => ({ value: value as { strategy: string; agent: string } }),
    readModel: (value) => ({ value: value as { model: string } }),
    readPermissions: (tools) => ({ value: tools }),
    ambientNames: () => [],
    observeLogin: () =>
      Promise.resolve({
        kind: 'observed',
        login: { billing: 'subscription', method: 'claude.ai' },
      }),
    performRound(round) {
      rounds.push(round);
      return Promise.resolve(answer(round));
    },
  };
  const entry: PuniAgentAdapterEntry = {
    strategy: 'cli',
    agent: 'fake',
    load: () => Promise.resolve(adapter),
  };
  return { entry, rounds };
}

const replied = (reply: unknown): PuniAdapterRoundOutcome => ({
  kind: 'replied',
  reply,
  receipt: { model: 'm-1', login: { billing: 'subscription', method: 'claude.ai' } },
});

/**
 * A workflow of one task, `brew`, that performs the round `request` asks for and keeps what it
 * left in `results`; it throws after the round while `crashes` is above zero, counting it down.
 */
function brewing(
  request: Omit<PuniTaskRoundRequest<typeof replySchema>, 'replySchema'>,
  results: PuniTaskRoundResult<{ text: string }>[],
  crashes = { left: 0 },
): PuniGraphWorkflow<object> {
  return {
    name: 'brewing',
    description: 'Brew a tea through a round.',
    inputs: {},
    build: () =>
      new StateGraph(State)
        .addNode(
          ...createRoundsTask<Shape, Update>('brew', {
            run: async (_state, _env, rounds) => {
              const left = await rounds.perform({ ...request, replySchema });
              results.push(left);
              if (crashes.left > 0) {
                crashes.left -= 1;
                throw new Error('the host went down after the round');
              }
              return { text: 'reply' in left ? left.reply.text : left.failure };
            },
          }),
        )
        .addEdge(START, 'brew')
        .addEdge('brew', END),
  };
}

const profiles = {
  profiles: {
    writer: {
      agent: { strategy: 'cli', agent: 'fake' },
      model: { model: 'm-1' },
      permissions: { push: 'allowed', pullRequest: 'allowed' },
    },
  },
};

/** An engine over the fake adapter `adapter`, and the env of a run in a scratch workspace. */
function open(adapter: PuniAgentAdapterEntry) {
  const root = mkdtempSync(join(tmpdir(), 'puni-graph-rounds-'));
  directories.push(root);
  const engine = createGraphWorkflowEngine({
    runStores: createHostRunStores(),
    clock: { now: () => new Date(Date.UTC(2031, 0, 1)) },
    timers: createManualTimers().timers,
    ids: createCountingIds(),
    ...createPerformingHost({ configuration: { profiles }, agentAdapters: [adapter] }),
  });
  return { engine, env: testEnv(root) };
}

const chosen = { profileChoice: { profile: 'writer' as PuniProfileName, byHint: {} } };

describe('[p20] the rounds a task performs itself', () => {
  test('a round in a workspace of its own works there, and may not push or open a pull request whatever its profile allows', async () => {
    const fake = fakeAdapter(() => replied({ text: 'green tea' }));
    const { engine, env } = open(fake.entry);
    const results: PuniTaskRoundResult<{ text: string }>[] = [];
    const workspace = { directory: join(env.workspace.root, 'leaf'), environment: { A: '1' } };

    const answer = await engine.start(
      brewing({ task: 'brew', key: 'one', instructions: 'Brew.', input: {}, workspace }, results),
      {},
      { inputs: {}, env, state: 'run.sqlite', ...chosen },
    );

    expect(answer).toMatchObject({ status: 'done', outputs: { text: 'green tea' } });
    const [round] = fake.rounds;
    expect(round?.workspace).toEqual({
      kind: 'worktree',
      directory: workspace.directory,
      environment: { A: '1', PUNI_PUSH: 'forbidden' },
    });
    expect(round?.profile.permissions).toMatchObject({
      push: 'forbidden',
      pullRequest: 'forbidden',
    });
  });

  test('a run that chose no profile fails the round naming why, and no agent is asked', async () => {
    const fake = fakeAdapter(() => replied({ text: 'green tea' }));
    const { engine, env } = open(fake.entry);
    const results: PuniTaskRoundResult<{ text: string }>[] = [];

    await engine.start(
      brewing({ task: 'brew', key: 'one', instructions: 'Brew.', input: {} }, results),
      {},
      { inputs: {}, env, state: 'run.sqlite' },
    );

    expect(fake.rounds).toEqual([]);
    expect(results).toHaveLength(1);
    expect(results[0]).toEqual({ failure: expect.stringContaining('profile') as string });
  });

  test('a round that fails, or whose reply does not meet its schema, fails naming why', async () => {
    const failing = fakeAdapter(() => ({ kind: 'failed', reason: 'the kettle broke' }));
    const unreadable = fakeAdapter(() => replied({ cups: 2 }));
    const failed: PuniTaskRoundResult<{ text: string }>[] = [];
    const misread: PuniTaskRoundResult<{ text: string }>[] = [];
    const request = { task: 'brew', key: 'one', instructions: 'Brew.', input: {} };

    const first = open(failing.entry);
    await first.engine.start(
      brewing(request, failed),
      {},
      {
        inputs: {},
        env: first.env,
        state: 'run.sqlite',
        ...chosen,
      },
    );
    const second = open(unreadable.entry);
    await second.engine.start(
      brewing(request, misread),
      {},
      {
        inputs: {},
        env: second.env,
        state: 'run.sqlite',
        ...chosen,
      },
    );

    expect(failed).toEqual([{ failure: 'the kettle broke' }]);
    expect(misread).toEqual([
      { failure: expect.stringContaining('the reply does not meet its schema') as string },
    ]);
  });

  test("a prove round whose profile's adapter does not confine is blocked naming the adapter", async () => {
    const unconfined = fakeAdapter(() => replied({ text: 'a test' }));
    const confined = fakeAdapter(() => replied({ text: 'a test' }), { confinement: 'declared' });
    const writer = 'writer' as PuniProfileName;
    const proving = { profileChoice: { profile: writer, byHint: { prove: writer } } };
    const request = {
      task: 'brew',
      key: 'one',
      instructions: 'Prove.',
      input: {},
      hint: 'prove' as PuniProfileHint,
    };
    const refused: PuniTaskRoundResult<{ text: string }>[] = [];
    const proved: PuniTaskRoundResult<{ text: string }>[] = [];

    const first = open(unconfined.entry);
    await first.engine.start(
      brewing(request, refused),
      {},
      { inputs: {}, env: first.env, state: 'run.sqlite', ...proving },
    );
    const second = open(confined.entry);
    await second.engine.start(
      brewing(request, proved),
      {},
      { inputs: {}, env: second.env, state: 'run.sqlite', ...proving },
    );

    expect(unconfined.rounds).toEqual([]);
    expect(refused).toEqual([
      {
        failure:
          "the cli adapter for fake cannot confine a prove round's edits and commands to its workspace",
      },
    ]);
    expect(confined.rounds).toHaveLength(1);
    expect(proved).toMatchObject([{ reply: { text: 'a test' } }]);
  });

  test('a round replayed after its node crashed reuses its kept reply, and its agent is not asked again', async () => {
    const fake = fakeAdapter(() => replied({ text: 'green tea' }));
    const { engine, env } = open(fake.entry);
    const results: PuniTaskRoundResult<{ text: string }>[] = [];
    const workflow = brewing(
      { task: 'brew', key: 'one', instructions: 'Brew.', input: {} },
      results,
      { left: 1 },
    );

    const crashed = await engine.start(
      workflow,
      {},
      {
        inputs: {},
        env,
        state: 'run.sqlite',
        ...chosen,
      },
    );
    const done = await engine.next(workflow, {}, env, 'run.sqlite');

    expect(crashed).toMatchObject({ status: 'failed' });
    expect(done).toMatchObject({ status: 'done', outputs: { text: 'green tea' } });
    expect(fake.rounds).toHaveLength(1);
    expect(results).toEqual([{ reply: { text: 'green tea' } }, { reply: { text: 'green tea' } }]);
  });
});

const added: PuniTreeDifference = {
  kind: 'added',
  path: 'tea.test.ts',
  mode: '100644',
  content: 'dGVh',
};

/**
 * A fake scratch port: the n-th scratch it opens is `/scratch/<n>`, which differs from its tree by
 * `added` until it is closed; what it does is noted in `events`.
 */
function fakeScratches(events: string[]): PuniVisitWorkspace['scratches'] {
  const open = new Set<string>();
  let opened = 0;
  return {
    openScratch(source) {
      opened += 1;
      const directory = `/scratch/${String(opened)}`;
      open.add(directory);
      events.push(`open ${directory}`);
      return Promise.resolve({ source, directory, tree: 'tree-1' });
    },
    differences({ directory }) {
      if (!open.has(directory)) return Promise.reject(new Error(`${directory} is closed`));
      events.push(`differences ${directory}`);
      return Promise.resolve([added]);
    },
    closeScratch({ directory }) {
      open.delete(directory);
      events.push(`close ${directory}`);
      return Promise.resolve();
    },
  };
}

/**
 * A workflow of one agent task, `find`, whose visits work in scratches of `scratches`; its judge
 * notes the differences it was given in `events`, and throws while `crashes` is above zero.
 */
function finding(
  performing: PuniAgentTaskPerforming,
  events: string[],
  crashes = { left: 0 },
): PuniGraphWorkflow<object> {
  const scratches = fakeScratches(events);
  return {
    name: 'finding',
    description: 'Find a bug in a scratch.',
    inputs: {},
    build: () =>
      new StateGraph(State)
        .addNode(
          ...createAgentTask<Shape, Update, typeof replySchema>('find', {
            ...performing,
            instructions: 'Find.',
            input: () => ({}),
            visitWorkspace: () => ({ scratches, source: { root: '/repo', commit: 'abc' } }),
            reply: {
              schema: replySchema,
              judge: (reply, _state, _env, { differences }) => {
                events.push(`judge ${JSON.stringify(differences)}`);
                if (crashes.left > 0) {
                  crashes.left -= 1;
                  return Promise.reject(new Error('the host went down while judging'));
                }
                return Promise.resolve({ kind: 'accepted', update: { text: reply.text } });
              },
            },
            then: END,
          }),
        )
        .addEdge(START, 'find'),
  };
}

const judged = `judge ${JSON.stringify([added])}`;

describe('[p20] the visit workspace of an agent task', () => {
  test('a round with a visit workspace runs its session there and closes it after', async () => {
    const events: string[] = [];
    const fake = fakeAdapter((round) => {
      events.push(`session ${round.workspace.directory}`);
      return replied({ text: 'a bug' });
    });
    const { engine, env } = open(fake.entry);

    const answer = await engine.start(
      finding({}, events),
      {},
      { inputs: {}, env, state: 'run.sqlite', ...chosen },
    );

    expect(answer).toMatchObject({ status: 'done', outputs: { text: 'a bug' } });
    expect(events).toEqual([
      'open /scratch/1',
      'session /scratch/1',
      'differences /scratch/1',
      'close /scratch/1',
      judged,
    ]);
    expect(fake.rounds[0]?.workspace.environment).toMatchObject({ PUNI_PUSH: 'forbidden' });
    expect(fake.rounds[0]?.profile.permissions).toMatchObject({
      push: 'forbidden',
      pullRequest: 'forbidden',
    });
  });

  test('a resumed round is judged from the differences journalled with its reply', async () => {
    const events: string[] = [];
    const fake = fakeAdapter(() => replied({ text: 'a bug' }));
    const { engine, env } = open(fake.entry);
    const workflow = finding({}, events, { left: 1 });

    const crashed = await engine.start(
      workflow,
      {},
      { inputs: {}, env, state: 'run.sqlite', ...chosen },
    );
    const done = await engine.next(workflow, {}, env, 'run.sqlite');

    expect(crashed).toMatchObject({ status: 'failed' });
    expect(done).toMatchObject({ status: 'done', outputs: { text: 'a bug' } });
    expect(fake.rounds).toHaveLength(1);
    expect(events).toEqual([
      'open /scratch/1',
      'differences /scratch/1',
      'close /scratch/1',
      judged,
      judged,
    ]);
  });

  test("a handed-out round's ticket names its visit workspace, kept until judged", async () => {
    const events: string[] = [];
    const fake = fakeAdapter(() => replied({ text: 'a bug' }));
    const { engine, env } = open(fake.entry);
    const workflow = finding({ pin: 'handOut' }, events);

    const handed = await engine.start(
      workflow,
      {},
      { inputs: {}, env, state: 'run.sqlite', ...chosen },
    );
    const waiting = [...events];
    const done = await engine.submit(workflow, {}, env, {
      state: 'run.sqlite',
      task: 'find',
      attempt: 1,
      reply: { text: 'a bug' },
    });

    expect(handed).toMatchObject({
      status: 'needs_agent',
      tasks: [{ task: 'find', workspace: '/scratch/1' }],
    });
    expect(waiting).toEqual(['open /scratch/1']);
    expect(done).toMatchObject({ status: 'done', outputs: { text: 'a bug' } });
    expect(fake.rounds).toEqual([]);
    expect(events).toEqual([
      'open /scratch/1',
      'differences /scratch/1',
      judged,
      'close /scratch/1',
    ]);
  });
});
