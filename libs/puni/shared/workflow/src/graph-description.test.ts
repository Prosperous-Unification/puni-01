import { describe, expect, test } from 'bun:test';
import { throws } from 'node:assert/strict';
import { Annotation, END, START, StateGraph } from '@langchain/langgraph';
import { type } from 'arktype';
import type { PuniDescribedRoute } from './contract';
import {
  describeGraphWorkflow,
  type PuniGraphWorkflow,
  readGraphWorkflow,
} from './graph-description';
import { createAgentTask, puniChannels, type PuniReplyVerdict, createTask } from './graph-tasks';
import { createSubgraphTask } from './graph-subgraph-task';
import { matchSteps } from './step-manifest';

const State = Annotation.Root({
  ...puniChannels,
  log: Annotation<string[]>({ reducer: (left, right) => [...left, ...right], default: () => [] }),
});
type Shape = typeof State.State;
type Update = typeof State.Update;
const accept = (): Promise<PuniReplyVerdict<Update>> =>
  Promise.resolve({ kind: 'accepted', update: {} });
const run = (id: string, code?: string) =>
  createTask<Shape, Update>(id, {
    ...(code === undefined ? {} : { step: { code, title: code } }),
    run: () => Promise.resolve({}),
  });
const ask = (id: string, then: string, code?: string, instructions = 'Test it.') =>
  createAgentTask<Shape, Update>(id, {
    ...(code === undefined ? {} : { step: { code, title: code } }),
    instructions,
    input: () => null,
    reply: { schema: type('object'), judge: accept },
    then,
  });

/** dev → build (plumbing) → qa (handed out, routes itself to ship) → ship. */
function change(instructions = 'Test it.'): PuniGraphWorkflow<null> {
  return {
    name: 'change',
    description: 'Develop, build, test and ship a change.',
    inputs: {},
    build: () =>
      new StateGraph(State)
        .addNode(...run('dev', 'dev'))
        .addNode(...run('build'))
        .addNode(...ask('qa', 'ship', 'qa', instructions))
        .addNode(...run('ship', 'ship'))
        .addEdge(START, 'dev')
        .addEdge('dev', 'build')
        .addEdge('build', 'qa')
        .addEdge('ship', END),
  };
}

const described = (workflow: PuniGraphWorkflow<null>) => {
  const read = describeGraphWorkflow(workflow, null);
  if ('problem' in read) throw new Error(read.problem);
  return read.description;
};

describe('[p20] a workflow on LangGraph described as data', () => {
  test('lists tasks in the order a run reaches them, with steps, needs and routes', () => {
    const description = described(change());

    expect(description.tasks.map(({ id, kind, needs }) => [id, kind, needs])).toEqual([
      ['dev', 'run', []],
      ['build', 'run', ['dev']],
      ['qa', 'agent', ['build']],
      ['ship', 'run', ['qa']],
    ]);
    expect(description.steps).toEqual([
      { code: 'dev', title: 'dev', task: 'dev', after: [] },
      { code: 'qa', title: 'qa', task: 'qa', after: ['dev'] },
      { code: 'ship', title: 'ship', task: 'ship', after: ['qa'] },
    ]);
    expect(description.routes).toEqual(
      expect.arrayContaining([
        { from: 'build', to: 'qa', conditional: false },
        { from: 'qa', to: 'qa', conditional: true },
        { from: 'qa', to: 'ship', conditional: true },
      ]) as PuniDescribedRoute[],
    );
  });

  test('names the reasons a branch gives for each task it may go to', () => {
    const description = described({
      ...change(),
      build: () =>
        new StateGraph(State)
          .addNode(...run('route'))
          .addNode(...run('a'))
          .addNode(...run('b'))
          .addEdge(START, 'route')
          .addConditionalEdges('route', () => 'first', {
            first: 'a',
            again: 'a',
            other: 'b',
          })
          .addEdge('a', END)
          .addEdge('b', END),
    });

    expect((description.routes ?? []).filter(({ from }) => from === 'route')).toEqual([
      { from: 'route', to: 'a', conditional: true, when: ['again', 'first'] },
      { from: 'route', to: 'b', conditional: true, when: ['other'] },
    ]);
  });

  test('has a digest that changes with an instruction', () => {
    expect(described(change()).digest).toMatch(/^[0-9a-f]{64}$/u);
    expect(described(change()).digest).toBe(described(change()).digest);
    expect(described(change('Look.')).digest).not.toBe(described(change()).digest);
  });

  test('has a digest that changes with a revision, a pin and a profile hint', () => {
    const pinned = (spec: { pin?: 'perform'; profileHint?: string }): PuniGraphWorkflow<null> => ({
      ...change(),
      build: () =>
        new StateGraph(State)
          .addNode(
            ...createAgentTask<Shape, Update>('qa', {
              ...spec,
              instructions: 'Test it.',
              input: () => null,
              reply: { schema: type('object'), judge: accept },
              then: END,
            }),
          )
          .addEdge(START, 'qa'),
    });

    const digests = [
      described({ ...change(), revision: 1 }),
      described({ ...change(), revision: 2 }),
      described(change()),
      described(pinned({})),
      described(pinned({ pin: 'perform' })),
      described(pinned({ profileHint: 'score' })),
    ].map(({ digest }) => digest);
    expect(new Set(digests).size).toBe(digests.length);
  });

  test('tells a join from edges of its own, inside a subgraph too, whatever order it names its tasks in', () => {
    const joining = (joins: readonly (readonly string[])[]) => {
      const graph = new StateGraph(State)
        .addNode(...run('a'))
        .addNode(...run('b'))
        .addNode(...run('c'))
        .addEdge(START, 'a')
        .addEdge(START, 'b');
      for (const join of joins) {
        const [first, ...more] = join as ('a' | 'b')[];
        if (first !== undefined) graph.addEdge(more.length === 0 ? first : [first, ...more], 'c');
      }
      return graph;
    };
    const holding = (joins: readonly (readonly string[])[]): PuniGraphWorkflow<null> => ({
      ...change(),
      build: () =>
        new StateGraph(State)
          .addNode(
            ...createSubgraphTask<Shape, Update, object, Shape>('inner', {
              graph: joining(joins),
              input: () => ({}),
              output: () => ({}),
            }),
          )
          .addEdge(START, 'inner'),
    });
    const alone = (joins: readonly (readonly string[])[]) =>
      described({ ...change(), build: () => joining(joins) });
    const joins = [{ from: ['a', 'b'], to: 'c' }];

    expect(alone([['a', 'b']]).joins).toEqual(joins);
    expect(described(holding([['a', 'b']])).tasks).toMatchObject([{ inside: { joins } }]);
    expect(alone([['a'], ['b']])).not.toHaveProperty('joins');
    for (const digestOf of [
      (given: readonly (readonly string[])[]) => alone(given).digest,
      (given: readonly (readonly string[])[]) => described(holding(given)).digest,
    ]) {
      expect(digestOf([['a', 'b']])).not.toBe(digestOf([['a'], ['b']]));
      expect(digestOf([['a', 'b']])).toBe(digestOf([['b', 'a']]));
      expect(digestOf([['a', 'b']])).toBe(
        digestOf([
          ['a', 'b'],
          ['b', 'a'],
        ]),
      );
    }
  });

  test('describes what is inside a subgraph, and its digest changes with it', () => {
    const holding = (instructions: string, then = 'done'): PuniGraphWorkflow<null> => ({
      ...change(),
      build: () => {
        const inner = new StateGraph(State)
          .addNode(...ask('look', then, undefined, instructions))
          .addNode(...run('done'))
          .addEdge(START, 'look')
          .addEdge(START, 'done');
        const outer = new StateGraph(State)
          .addNode(
            ...createSubgraphTask<Shape, Update, object, Shape>('inner', {
              graph: inner,
              input: () => ({}),
              output: () => ({}),
            }),
          )
          .addEdge(START, 'inner');
        return new StateGraph(State)
          .addNode(
            ...createSubgraphTask<Shape, Update, object, Shape>('outer', {
              graph: outer,
              input: () => ({}),
              output: () => ({}),
            }),
          )
          .addEdge(START, 'outer');
      },
    });

    expect(described(holding('Look.')).tasks).toMatchObject([
      {
        id: 'outer',
        inside: { tasks: [{ id: 'inner', inside: { tasks: [{ id: 'done' }, { id: 'look' }] } }] },
      },
    ]);
    const digests = [holding('Look.'), holding('Look again.'), holding('Look.', END)].map(
      (workflow) => described(workflow).digest,
    );
    expect(new Set(digests).size).toBe(digests.length);
  });

  test('matches a step manifest that chains its steps in order', () => {
    const manifest = {
      version: 1,
      project: { id: 'p', revision: 1 },
      default: ['dev', 'qa', 'ship'],
      types: [],
    } as const;

    expect(matchSteps(described(change()), manifest)).toMatchObject({
      matches: true,
      isChainInStepOrder: true,
    });
  });

  test('a step reached both directly and through another step comes after the nearest only', () => {
    const workflow: PuniGraphWorkflow<null> = {
      name: 'shortcut',
      description: 'Ship needs dev and qa.',
      inputs: {},
      build: () =>
        new StateGraph(State)
          .addNode(...run('dev', 'dev'))
          .addNode(...run('qa', 'qa'))
          .addNode(...run('ship', 'ship'))
          .addEdge(START, 'dev')
          .addEdge('dev', 'qa')
          .addEdge(['dev', 'qa'], 'ship')
          .addEdge('ship', END),
    };

    expect(described(workflow).steps.map(({ code, after }) => [code, after])).toEqual([
      ['dev', []],
      ['qa', ['dev']],
      ['ship', ['qa']],
    ]);
  });
});

describe('[p20] a workflow on LangGraph that puni cannot read is refused', () => {
  const refusal = (build: (sdk: unknown) => unknown) => {
    const read = readGraphWorkflow({ name: 'odd', description: 'Odd.', inputs: {}, build });
    return 'problem' in read ? read.problem : 'read';
  };

  test('a node no puni factory made', () => {
    expect(
      refusal(() => new StateGraph(State).addNode('raw', () => ({})).addEdge(START, 'raw')),
    ).toBe(
      'workflow odd: the node raw was not made by createTask, createAgentTask or createSubgraphTask',
    );
  });

  test('a subgraph with a node no puni factory made', () => {
    expect(
      refusal(() =>
        new StateGraph(State)
          .addNode(
            ...createSubgraphTask<Shape, Update, object, Shape>('sub', {
              graph: new StateGraph(State).addNode('raw', () => ({})).addEdge(START, 'raw'),
              input: () => ({}),
              output: () => ({}),
            }),
          )
          .addEdge(START, 'sub'),
      ),
    ).toBe(
      'workflow odd: in the subgraph sub, the node raw was not made by createTask, createAgentTask or createSubgraphTask',
    );
  });

  test('a conditional branch that declares no targets', () => {
    expect(
      refusal(() =>
        new StateGraph(State)
          .addNode(...run('a'))
          .addNode(...run('b'))
          .addEdge(START, 'a')
          .addConditionalEdges('a', () => 'b'),
      ),
    ).toBe(
      'workflow odd: the branch condition out of a declares no targets; give addConditionalEdges the nodes it may go to',
    );
  });

  test('a static edge out of a handed-out task', () => {
    expect(
      refusal(() =>
        new StateGraph(State)
          .addNode(...ask('qa', 'ship'))
          .addNode(...run('ship'))
          .addNode(...run('other'))
          .addEdge(START, 'qa')
          .addEdge('qa', 'other'),
      ),
    ).toBe(
      'workflow odd: the handed-out task qa has an edge or branch to other; it routes itself, so name other in its then',
    );
  });

  test('a step code the platform cannot hold, and a step without a title', () => {
    const stepped = (code: string, title: string) => () =>
      new StateGraph(State)
        .addNode(
          ...createTask<Shape, Update>('a', {
            step: { code, title },
            run: () => Promise.resolve({}),
          }),
        )
        .addEdge(START, 'a');

    expect(refusal(stepped('s1', 'One'))).toBe(
      'workflow odd: the task a has the step code s1, which is not a lower-case letter then lower-case letters, digits or hyphens, at most 32 in all, or is an ordinal s<digits>',
    );
    expect(refusal(stepped('Dev', 'Dev'))).toContain('the task a has the step code Dev');
    expect(refusal(stepped('dev', ' '))).toBe(
      'workflow odd: the task a has a step without a title',
    );
  });

  test('a build that uses the SDK, a build that is no graph, and a shape that is no workflow', () => {
    expect(
      refusal((sdk: unknown) => {
        Reflect.get(sdk as object, 'call');
        return new StateGraph(State);
      }),
    ).toBe(
      'workflow odd cannot be built: the workflow used the SDK (call) while its graph was built',
    );
    expect(refusal(() => ({}))).toBe(
      'workflow odd cannot be built: workflow odd built no StateGraph',
    );
    expect(readGraphWorkflow({ name: 'Odd' })).toEqual({
      problem: 'has no name of lower-case words joined by hyphens',
    });
    expect(readGraphWorkflow({ name: 'odd', description: 'x', inputs: {} })).toEqual({
      problem: 'workflow odd has no build function',
    });
  });

  test('a well-made module is read as a workflow', () => {
    expect(
      readGraphWorkflow({ ...change(), inputs: { who: { description: 'Whom.' } } }),
    ).toHaveProperty('workflow');
  });

  test('a module keeps its revision, which must be a whole number', () => {
    const read = (revision: unknown) => readGraphWorkflow({ ...change(), revision });

    expect(read(2)).toMatchObject({ workflow: { revision: 2 } });
    expect(read(1.5)).toEqual({
      problem: 'workflow change has a revision that is not a whole number',
    });
  });
});

describe('[p10] [smoke] a workflow graph a run could not finish, or could loop in forever, is refused', () => {
  const refusal = (build: () => unknown) => {
    const read = readGraphWorkflow({ name: 'odd', description: 'Odd.', inputs: {}, build });
    return 'problem' in read ? read.problem : 'read';
  };
  const bounded = (id: string, visits: number) =>
    createTask<Shape, Update>(id, { visits, run: () => Promise.resolve({}) });
  const unbounded = (tasks: string) =>
    `workflow odd: the tasks ${tasks} form a loop no task on it bounds; give one of them visits, the most times one run finishes it`;

  test('a task no route from START reaches', () => {
    expect(
      refusal(() =>
        new StateGraph(State)
          .addNode(...run('a'))
          .addNode(...run('b'))
          .addNode(...run('c'))
          .addEdge(START, 'a')
          .addEdge('a', END)
          .addEdge('c', 'b'),
      ),
    ).toBe(
      'workflow odd: no route from START reaches the tasks b, c; route to them or remove them',
    );
  });

  test('tasks no route from reaches END', () => {
    expect(
      refusal(() =>
        new StateGraph(State)
          .addNode(...bounded('a', 3))
          .addNode(...run('b'))
          .addEdge(START, 'a')
          .addEdge('a', 'b')
          .addEdge('b', 'a'),
      ),
    ).toBe(
      'workflow odd: no route from the tasks a, b reaches END, so a run that enters them never finishes',
    );
  });

  test('a loop no task on it bounds, and a run task that routes to itself', () => {
    const loop = (first: (id: string) => ReturnType<typeof run>) => () =>
      new StateGraph(State)
        .addNode(...first('a'))
        .addNode(...run('b'))
        .addEdge(START, 'a')
        .addEdge('a', 'b')
        .addConditionalEdges('b', () => END, ['a', END]);
    expect(refusal(loop(run))).toBe(unbounded('a, b'));
    expect(refusal(loop((id) => bounded(id, 2)))).toBe('read');
    expect(
      refusal(() =>
        new StateGraph(State)
          .addNode(...run('a'))
          .addEdge(START, 'a')
          .addConditionalEdges('a', () => END, ['a', END]),
      ),
    ).toBe(unbounded('a'));
  });

  test("an agent task's rounds are no loop, but a then that names it is", () => {
    const routed = (targets: string[]) => () =>
      new StateGraph(State)
        .addNode(
          ...createAgentTask<Shape, Update>('qa', {
            instructions: 'Test it.',
            input: () => null,
            reply: { schema: type('object'), judge: accept },
            then: { route: () => END, targets },
          }),
        )
        .addEdge(START, 'qa');
    expect(refusal(routed([END]))).toBe('read');
    expect(refusal(routed(['qa', END]))).toBe(unbounded('qa'));
  });

  test('a task with no route out ends the run, and a loop inside a subgraph is judged too', () => {
    const inner = (first: (id: string) => ReturnType<typeof run>) => () =>
      new StateGraph(State)
        .addNode(
          ...createSubgraphTask<Shape, Update, object, Shape>('sub', {
            graph: new StateGraph(State)
              .addNode(...first('a'))
              .addNode(...run('b'))
              .addEdge(START, 'a')
              .addConditionalEdges('a', () => 'b', ['b', END])
              .addConditionalEdges('b', () => END, ['a', END]),
            input: () => ({}),
            output: () => ({}),
          }),
        )
        .addEdge(START, 'sub');
    expect(refusal(inner((id) => bounded(id, 1)))).toBe('read');
    expect(refusal(inner(run))).toBe(
      `workflow odd: in the subgraph sub, ${unbounded('a, b').slice('workflow odd: '.length)}`,
    );
  });

  test('visits are described, and must be a whole number from 1', () => {
    const workflow: PuniGraphWorkflow<null> = {
      name: 'loop',
      description: 'Loop.',
      inputs: {},
      build: () =>
        new StateGraph(State)
          .addNode(...bounded('a', 2))
          .addEdge(START, 'a')
          .addConditionalEdges('a', () => END, ['a', END]),
    };
    expect(described(workflow).tasks).toMatchObject([{ id: 'a', visits: 2 }]);
    throws(
      () => bounded('a', 0),
      /^puni\/shared-workflow\/WorkflowDefective: visits must be a whole number from 1, not 0$/u,
    );
  });
});
