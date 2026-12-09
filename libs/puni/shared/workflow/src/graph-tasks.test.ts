import { describe, expect, test } from 'bun:test';
import { doesNotThrow, rejects, throws } from 'node:assert/strict';
import { Annotation, Command, END, MemorySaver, START, StateGraph } from '@langchain/langgraph';
import { type } from 'arktype';
import { testEnv } from '@puni-monorepo/shared-testing';
import {
  createAgentTask,
  envKey,
  type PuniGraphTicket,
  puniChannels,
  type PuniReplyVerdict,
  createTask,
} from './graph-tasks';
import { createSubgraphTask } from './graph-subgraph-task';
import { PuniTaskFailed, PuniTaskRouteUndeclared, PuniTaskVisitsSpent } from './failures';

const State = Annotation.Root({
  ...puniChannels,
  log: Annotation<string[]>({ reducer: (left, right) => [...left, ...right], default: () => [] }),
  verdict: Annotation<string>({ reducer: (_, next) => next, default: () => '' }),
});
type Shape = typeof State.State;
type Update = typeof State.Update;

/**
 * init (run, logs its env's actor) → review (handed to a person, judged by `judge`) → report.
 * Counts how often the judge runs.
 */
function open(judge: (reply: unknown, state: Shape) => PuniReplyVerdict<Update>) {
  const judged: unknown[] = [];
  const graph = new StateGraph(State)
    .addNode(
      ...createTask<Shape, Update>('init', {
        step: { code: 'dev', title: 'Dev' },
        run: (_state, env) => Promise.resolve({ log: [`init by ${env.actor.id}`] }),
      }),
    )
    .addNode(
      ...createAgentTask<Shape, Update>('review', {
        performer: 'person',
        step: { code: 'qa', title: 'QA' },
        instructions: 'Say whether it passed.',
        input: (state) => ({ made: state.log }),
        reply: {
          schema: type({ passed: 'boolean' }),
          judge: (reply, state) => {
            judged.push(reply);
            return Promise.resolve(judge(reply, state));
          },
        },
        then: 'report',
      }),
    )
    .addNode(
      ...createTask<Shape, Update>('report', { run: () => Promise.resolve({ log: ['report'] }) }),
    )
    .addEdge(START, 'init')
    .addEdge('init', 'review')
    .addEdge('report', END)
    .compile({ checkpointer: new MemorySaver() });
  const config = {
    configurable: {
      thread_id: 'run-1',
      [envKey]: testEnv('/w', { actor: { kind: 'person', id: 'ada' } }),
    },
  };
  const ticket = async () => {
    const state = await graph.getState(config);
    return state.tasks.flatMap((task) =>
      task.interrupts.map((pause) => pause.value as PuniGraphTicket),
    )[0];
  };
  const resume = (reply: unknown) => graph.invoke(new Command({ resume: reply }), config);
  return { graph, config, ticket, resume, judged };
}

const passOrFail = (reply: unknown): PuniReplyVerdict<Update> =>
  typeof reply === 'object' && reply !== null && 'passed' in reply && reply.passed === true
    ? { kind: 'accepted', update: { verdict: 'passed' } }
    : { kind: 'refused', reason: 'it must pass' };

describe('[p20] puni tasks on LangGraph', () => {
  test("a run task is given the step's signal", async () => {
    const stop = new AbortController();
    stop.abort();
    let seen: AbortSignal | undefined;
    const [, action] = createTask<Shape, Update>('watch', {
      run: (_state, _env, signal) => {
        seen = signal;
        return Promise.resolve({});
      },
    });
    await action(
      { puniInputs: {}, puniTurns: {}, puniVisits: {}, log: [], verdict: '' },
      {
        configurable: { [envKey]: testEnv('/w') },
        signal: stop.signal,
      },
    );
    expect(seen?.aborted).toBe(true);
  });

  test('a task that routes itself where it declared no route is refused, so the described routes hold', async () => {
    const config = { configurable: { thread_id: 'run-1', [envKey]: testEnv('/w') } };
    const isUndeclared = (message: string) => (caught: unknown) =>
      caught instanceof PuniTaskFailed &&
      caught.cause instanceof PuniTaskRouteUndeclared &&
      caught.cause.message === message;
    const sneaky = new StateGraph(State)
      .addNode(
        ...createTask<Shape, Update>('loop', {
          run: () => Promise.resolve(new Command({ goto: 'loop' }) as unknown as Update),
        }),
      )
      .addEdge(START, 'loop')
      .compile({ checkpointer: new MemorySaver() });
    await rejects(
      sneaky.invoke({}, config),
      isUndeclared(
        'the task loop routed itself to loop; only an agent task routes itself, to a target its then names',
      ),
    );
    const astray = new StateGraph(State)
      .addNode(
        ...createAgentTask<Shape, Update>('qa', {
          instructions: 'Test it.',
          input: () => null,
          reply: {
            schema: type('object'),
            judge: () => Promise.resolve({ kind: 'accepted', update: {} }),
          },
          then: { targets: ['done'], route: () => 'elsewhere' },
        }),
      )
      .addNode(...createTask<Shape, Update>('done', { run: () => Promise.resolve({}) }))
      .addNode(...createTask<Shape, Update>('elsewhere', { run: () => Promise.resolve({}) }))
      .addEdge(START, 'qa')
      .addEdge('done', 'elsewhere')
      .compile({ checkpointer: new MemorySaver() });
    await astray.invoke({}, config);
    await rejects(
      astray.invoke(new Command({ resume: {} }), config),
      isUndeclared(
        'the task qa routed itself to elsewhere, which its then does not name; it names done',
      ),
    );
  });

  test('a task finished as many times as its visits stops the run there, naming its bound', async () => {
    let runs = 0;
    const graph = new StateGraph(State)
      .addNode(
        ...createTask<Shape, Update>('spin', {
          visits: 3,
          run: () => {
            runs += 1;
            return Promise.resolve({ log: ['spin'] });
          },
        }),
      )
      .addEdge(START, 'spin')
      .addConditionalEdges('spin', () => 'spin', ['spin', END])
      .compile({ checkpointer: new MemorySaver() });
    const config = { configurable: { thread_id: 'run-1', [envKey]: testEnv('/w') } };
    await rejects(graph.invoke({}, config), (caught) => {
      expect(caught).toBeInstanceOf(PuniTaskFailed);
      const { cause } = caught as Error;
      expect(cause).toBeInstanceOf(PuniTaskVisitsSpent);
      expect(String(cause)).toContain(
        'the task spin was finished 3 times, the most its visits allow until the next step, which lets it finish 3 more',
      );
      return true;
    });
    expect(runs).toBe(3);
    expect((await graph.getState(config)).values).toMatchObject({ puniVisits: { spin: 3 } });
  });

  test('a reply schema no JSON schema can hold is refused naming its task', () => {
    const asking = (schema: type.Any) => () =>
      createAgentTask<Shape, Update>('review', {
        instructions: 'Say whether it passed.',
        input: () => null,
        reply: { schema, judge: () => Promise.resolve({ kind: 'accepted', update: {} }) },
        then: END,
      });
    const refusal =
      /^puni\/shared-workflow\/WorkflowDefective: the reply schema of the task review has no JSON schema$/u;

    throws(asking(type({ passed: 'string.numeric.parse' })), refusal);
    throws(asking(type('string').narrow((text) => text !== '')), refusal);
    doesNotThrow(asking(type({ passed: 'boolean' })));
  });

  test('the judge is given the reply as its schema reads it', async () => {
    const judged: unknown[] = [];
    const schema = type({ passed: 'boolean', note: "string = 'none'" });
    const graph = new StateGraph(State)
      .addNode(
        ...createAgentTask<Shape, Update, typeof schema>('review', {
          performer: 'person',
          instructions: 'Say whether it passed.',
          input: () => null,
          reply: {
            schema,
            judge: (reply) => {
              judged.push(reply);
              return Promise.resolve({ kind: 'accepted', update: { verdict: reply.note } });
            },
          },
          then: END,
        }),
      )
      .addEdge(START, 'review')
      .compile({ checkpointer: new MemorySaver() });
    const config = { configurable: { thread_id: 'run-1', [envKey]: testEnv('/w') } };
    await graph.invoke({}, config);

    const done = await graph.invoke(new Command({ resume: { passed: true } }), config);

    expect(judged).toEqual([{ passed: true, note: 'none' }]);
    expect(done.verdict).toBe('none');
  });

  test('a run task reads the step env; a handed-out task pauses the run with its ticket', async () => {
    const { graph, config, ticket } = open(passOrFail);

    await graph.invoke({}, config);

    expect(await ticket()).toEqual({
      task: 'review',
      performer: 'person',
      step: { code: 'qa', title: 'QA' },
      instructions: 'Say whether it passed.',
      input: { made: ['init by ada'] },
      replySchema: {
        type: 'object',
        properties: { passed: { type: 'boolean' } },
        required: ['passed'],
      },
    });
  });

  test('a reply missing its schema, or refused by the judge, hands the task out again with why', async () => {
    const { graph, config, ticket, resume, judged } = open(passOrFail);
    await graph.invoke({}, config);

    await resume({ passed: 'yes' });
    const shapeless = await ticket();
    await resume({ passed: false });
    const refused = await ticket();

    expect(shapeless?.refusal).toContain(
      'the reply does not meet its schema: passed must be boolean',
    );
    expect(refused?.refusal).toBe('it must pass');
    expect(judged).toEqual([{ passed: false }]);
  });

  test('an accepted reply ends the task with the update and goes on once, the judge once per reply', async () => {
    const { graph, config, resume, judged } = open(passOrFail);
    await graph.invoke({}, config);

    const done = await resume({ passed: true });

    expect(done.verdict).toBe('passed');
    expect(done.log).toEqual(['init by ada', 'report']);
    expect(judged).toEqual([{ passed: true }]);
    expect((await graph.getState(config)).next).toEqual([]);
  });

  test('a reply the judge takes as a round hands the task out again with the next input', async () => {
    const { graph, config, ticket, resume } = open((reply) =>
      reply !== null && typeof reply === 'object' && 'passed' in reply && reply.passed === true
        ? { kind: 'accepted', update: { verdict: 'passed' } }
        : { kind: 'again', nextInput: { round: 2 } },
    );
    await graph.invoke({}, config);

    await resume({ passed: false });

    expect(await ticket()).toMatchObject({ input: { round: 2 } });
    expect((await ticket())?.refusal).toBeUndefined();
  });

  test('a follow-up the judge asked for keeps its input through a refused reply', async () => {
    let rounds = 0;
    const { graph, config, ticket, resume } = open(() =>
      rounds++ === 0
        ? { kind: 'again', nextInput: { round: 2 } }
        : { kind: 'refused', reason: 'it must pass' },
    );
    await graph.invoke({}, config);

    await resume({ passed: false });
    await resume({ passed: 'yes' });
    const shapeless = await ticket();
    await resume({ passed: false });
    const refused = await ticket();

    expect(shapeless).toMatchObject({ input: { round: 2 } });
    expect(refused).toMatchObject({ input: { round: 2 }, refusal: 'it must pass' });
  });

  test('a judge and a run task are told their task and a key that stays the same when replayed', async () => {
    const seen: unknown[] = [];
    let failing = true;
    const graph = new StateGraph(State)
      .addNode(
        ...createTask<Shape, Update>('init', {
          run: (_state, env) => {
            seen.push(env.run);
            return Promise.resolve({ log: ['init'] });
          },
        }),
      )
      .addNode(
        ...createAgentTask<Shape, Update>('review', {
          performer: 'person',
          instructions: 'Say whether it passed.',
          input: () => null,
          reply: {
            schema: type({ passed: 'boolean' }),
            judge: (_reply, _state, env) => {
              seen.push(env.run);
              if (failing) {
                failing = false;
                return Promise.reject(new Error('the judge stopped'));
              }
              return Promise.resolve({ kind: 'accepted', update: {} });
            },
          },
          then: END,
        }),
      )
      .addEdge(START, 'init')
      .addEdge('init', 'review')
      .compile({ checkpointer: new MemorySaver() });
    const run = { runId: 'run-1', workflow: 'w', startedAt: '2031-01-01T00:00:00.000Z' };
    const config = {
      configurable: { thread_id: 'run-1', [envKey]: { ...testEnv('/w'), run } },
    };
    await graph.invoke({}, config);

    await rejects(graph.invoke(new Command({ resume: { passed: true } }), config));
    await graph.invoke(null, config);

    const key = { executionKey: expect.any(String) as string };
    expect(seen).toEqual([
      { ...run, task: 'init', ...key },
      { ...run, task: 'review', ...key },
      { ...run, task: 'review', ...key },
    ]);
    const [, judged, replayed] = seen as { executionKey: string }[];
    expect(replayed?.executionKey).toBe(judged?.executionKey ?? '');
  });

  test('the compiled graph holds each task kind and step, and where a handed-out task may go', async () => {
    const { graph } = open(passOrFail);
    const drawn = await graph.getGraphAsync();

    expect(drawn.nodes['init']?.metadata).toEqual({
      puni: { kind: 'run', step: { code: 'dev', title: 'Dev' } },
    });
    expect(drawn.nodes['review']?.metadata).toMatchObject({
      puni: { kind: 'agent', performer: 'person' },
    });
    expect(
      drawn.edges.map((edge) => `${edge.source}->${edge.target}${edge.conditional ? '?' : ''}`),
    ).toEqual(expect.arrayContaining(['review->review?', 'review->report?']) as string[]);
  });

  test('a node run outside puni has no env and is refused naming the key', async () => {
    const { graph } = open(passOrFail);

    await rejects(
      graph.invoke({}, { configurable: { thread_id: 'bare' } }),
      (caught: unknown) =>
        caught instanceof PuniTaskFailed &&
        caught.cause instanceof Error &&
        caught.cause.message ===
          `the node ran without a puni env in configurable.${envKey}; run it through puni's engine`,
    );
  });

  test('a subgraph with its own schema hands back one update, and a pause inside it resumes', async () => {
    const Child = Annotation.Root({
      ...puniChannels,
      topic: Annotation<string>({ reducer: (_, next) => next, default: () => '' }),
      answer: Annotation<unknown>({ reducer: (_, next) => next, default: () => null }),
    });
    const child = new StateGraph(Child)
      .addNode(
        ...createAgentTask<typeof Child.State, typeof Child.Update>('ask', {
          instructions: 'Ask.',
          input: ({ topic }) => ({ about: topic }),
          reply: {
            schema: type('string'),
            judge: (answer) => Promise.resolve({ kind: 'accepted', update: { answer } }),
          },
          then: END,
        }),
      )
      .addEdge(START, 'ask');
    const graph = new StateGraph(State)
      .addNode(
        ...createTask<Shape, Update>('first', { run: () => Promise.resolve({ log: ['first'] }) }),
      )
      .addNode(
        ...createSubgraphTask<Shape, Update, { topic: string }, typeof Child.State>('sub', {
          graph: child,
          input: (state) => ({ topic: state.log.join(',') }),
          output: (done) => ({ log: [`sub got ${JSON.stringify(done.answer)}`] }),
        }),
      )
      .addEdge(START, 'first')
      .addEdge('first', 'sub')
      .addEdge('sub', END)
      .compile({ checkpointer: new MemorySaver() });
    const config = { configurable: { thread_id: 'sub-1', [envKey]: testEnv('/w') } };

    await graph.invoke({}, config);
    const paused = await graph.getState(config);
    const done = await graph.invoke(new Command({ resume: 'yes' }), config);

    expect(paused.next).toEqual(['sub']);
    expect(done.log).toEqual(['first', 'sub got "yes"']);
    expect((await graph.getGraphAsync()).nodes['sub']?.metadata).toMatchObject({
      puni: { kind: 'subgraph', inside: { tasks: [{ id: 'ask', kind: 'agent' }] } },
    });
  });
});
