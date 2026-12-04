import type { BaseCheckpointSaver } from '@langchain/langgraph-checkpoint';
import type {
  DescribedInside,
  DescribedJoin,
  DescribedRoute,
  DescribedStep,
  DescribedTask,
  WorkflowDescription,
  WorkflowInput,
} from './contract';
import type { GraphTaskMetadata } from './graph-tasks';
import { isStepCode } from './definition';
import { sortJoins, sortRoutes } from './graph-routes';
import { sha256 } from './sha256';

/** `value` as JSON with every object's keys sorted, so equal values have equal text. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, member: unknown) =>
    typeof member === 'object' && member !== null && !Array.isArray(member)
      ? Object.fromEntries(
          Object.entries(member).sort(([left], [right]) => (left < right ? -1 : 1)),
        )
      : member,
  );
}

/** LangGraph's names for where a run starts and ends. */
const start = '__start__';
const end = '__end__';

/**
 * What puni reads of a LangGraph `StateGraph` before it is compiled: its nodes with their
 * metadata and declared `ends`, its static edges, its conditional branches with their declared
 * targets, and its joins.
 */
export interface WorkflowGraph {
  readonly nodes: Readonly<
    Record<
      string,
      {
        readonly metadata?: Readonly<Record<string, unknown>> | undefined;
        readonly ends?: readonly string[] | undefined;
      }
    >
  >;
  readonly edges: ReadonlySet<readonly [string, string]>;
  readonly branches: Readonly<
    Record<
      string,
      Readonly<Record<string, { readonly ends?: Readonly<Record<string, string>> | undefined }>>
    >
  >;
  readonly waitingEdges: ReadonlySet<readonly [readonly string[], string]>;
  /** The graph compiled to run with LangGraph's `checkpointer`. */
  compile(options: { readonly checkpointer: BaseCheckpointSaver }): CompiledWorkflowGraph;
}

/**
 * What the engine calls on a compiled graph: streaming a step's task events, stopped when `signal`
 * aborts, and reading its state.
 */
export interface CompiledWorkflowGraph {
  stream(
    input: unknown,
    options: {
      readonly configurable: Readonly<Record<string, unknown>>;
      readonly streamMode: ('tasks' | 'custom')[];
      readonly signal?: AbortSignal;
      readonly recursionLimit?: number;
    },
  ): Promise<AsyncIterable<unknown>>;
  getState(config: { readonly configurable: Readonly<Record<string, unknown>> }): Promise<{
    readonly values: unknown;
    /** When the state's checkpoint was taken; none when the run has no checkpoint yet. */
    readonly createdAt?: string | undefined;
    readonly next: readonly string[];
    readonly tasks: readonly {
      readonly name: string;
      readonly interrupts: readonly {
        readonly id?: string | undefined;
        readonly value?: unknown;
      }[];
    }[];
  }>;
}

/**
 * A workflow on LangGraph: its name, description and inputs, and `build`, which wires its graph of
 * puni tasks over the SDK the tasks call and answers it uncompiled; the engine compiles it with
 * the store its runs are kept in. `build` must not call the SDK.
 */
export interface GraphWorkflow<Sdk, Graph extends WorkflowGraph = WorkflowGraph> {
  readonly name: string;
  readonly description: string;
  readonly inputs: Readonly<Record<string, WorkflowInput>>;
  /** Raised when what puni cannot read changes, such as a route's or a judge's code, so a run started before is refused rather than misled. */
  readonly revision?: number | undefined;
  build(sdk: Sdk): Graph;
}

/** Whether `value` is an object that is not an array. */
function isObject(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Whether `value` is what `subgraphTask` keeps of a subgraph: what is inside it, or a problem. */
function isInside(value: unknown): value is DescribedInside | { readonly problem: string } {
  return (
    isObject(value) &&
    (typeof value['problem'] === 'string' ||
      (Array.isArray(value['tasks']) && Array.isArray(value['routes'])))
  );
}

/** The {@link GraphTaskMetadata} `value` holds, or `undefined` when it holds none. */
function taskMetadataOf(value: unknown): GraphTaskMetadata | undefined {
  if (!isObject(value) || !isObject(value['puni'])) return undefined;
  const puni = value['puni'];
  const step = puni['step'];
  const stepPart =
    isObject(step) && typeof step['code'] === 'string' && typeof step['title'] === 'string'
      ? { step: { code: step['code'], title: step['title'] } }
      : {};
  if (puni['kind'] === 'run') return { kind: 'run', ...stepPart };
  if (puni['kind'] === 'subgraph' && isInside(puni['inside']))
    return { kind: 'subgraph', ...stepPart, inside: puni['inside'] };
  if (
    puni['kind'] === 'agent' &&
    (puni['performer'] === 'agent' || puni['performer'] === 'person') &&
    typeof puni['instructions'] === 'string' &&
    isObject(puni['replySchema'])
  ) {
    return {
      kind: 'agent',
      performer: puni['performer'],
      ...stepPart,
      ...(puni['pin'] === 'handOut' || puni['pin'] === 'perform' ? { pin: puni['pin'] } : {}),
      ...(typeof puni['profileHint'] === 'string' ? { profileHint: puni['profileHint'] } : {}),
      instructions: puni['instructions'],
      replySchema: puni['replySchema'],
    };
  }
  return undefined;
}

/** A graph whose tasks and routes have been read, as {@link readGraph} reads them. */
interface ReadGraph {
  readonly tasks: ReadonlyMap<string, GraphTaskMetadata>;
  readonly routes: readonly DescribedRoute[];
  readonly joins: readonly DescribedJoin[];
}

/**
 * The tasks, routes and joins of `graph`, or what is wrong with it: a node no puni factory made; a
 * conditional branch without declared targets, which no description could list; a static edge
 * or branch out of a handed-out task, which LangGraph would follow on each of its rounds; or a
 * route to a node the graph does not have; or a step whose code the platform cannot hold, or
 * that has no title; or a subgraph with any of these.
 */
export function readGraph(
  graph: Omit<WorkflowGraph, 'compile'>,
): ReadGraph | { readonly problem: string } {
  const tasks = new Map<string, GraphTaskMetadata>();
  for (const [id, node] of Object.entries(graph.nodes)) {
    const metadata = taskMetadataOf(node.metadata);
    if (metadata === undefined) {
      return { problem: `the node ${id} was not made by runTask, agentTask or subgraphTask` };
    }
    if (metadata.kind === 'subgraph' && 'problem' in metadata.inside) {
      return { problem: `in the subgraph ${id}, ${metadata.inside.problem}` };
    }
    const { step } = metadata;
    if (step !== undefined && !isStepCode(step.code)) {
      return {
        problem: `the task ${id} has the step code ${step.code}, which is not a lower-case letter then lower-case letters, digits or hyphens, at most 32 in all, or is an ordinal s<digits>`,
      };
    }
    if (step !== undefined && step.title.trim() === '') {
      return { problem: `the task ${id} has a step without a title` };
    }
    tasks.set(id, metadata);
  }
  const routes: DescribedRoute[] = [];
  for (const [from, to] of graph.edges) routes.push({ from, to, conditional: false });
  for (const [sources, to] of graph.waitingEdges) {
    for (const from of sources) routes.push({ from, to, conditional: false });
  }
  for (const [from, branches] of Object.entries(graph.branches)) {
    for (const [name, branch] of Object.entries(branches)) {
      if (branch.ends === undefined) {
        return {
          problem: `the branch ${name} out of ${from} declares no targets; give addConditionalEdges the nodes it may go to`,
        };
      }
      for (const to of new Set(Object.values(branch.ends)))
        routes.push({ from, to, conditional: true });
    }
  }
  for (const [from, node] of Object.entries(graph.nodes)) {
    for (const to of node.ends ?? []) routes.push({ from, to, conditional: true });
  }
  for (const route of routes) {
    for (const id of [route.from, route.to]) {
      if (id !== start && id !== end && !tasks.has(id)) {
        return {
          problem: `a route from ${route.from} goes to ${route.to}, which the graph has no node for`,
        };
      }
    }
    const from = tasks.get(route.from);
    if (
      from?.kind === 'agent' &&
      !(route.conditional && graph.nodes[route.from]?.ends?.includes(route.to) === true)
    ) {
      return {
        problem: `the handed-out task ${route.from} has an edge or branch to ${route.to}; it routes itself, so name ${route.to} in its then`,
      };
    }
  }
  return { tasks, routes: sortRoutes(routes), joins: sortJoins(graph.waitingEdges) };
}

/** The tasks of `read` in the order a run reaches them from its start, ties by id. */
function orderTasks(read: ReadGraph): string[] {
  const order: string[] = [];
  let frontier = [start];
  const seen = new Set(frontier);
  while (frontier.length > 0) {
    const next = [
      ...new Set(
        read.routes
          .filter(
            (route) => frontier.includes(route.from) && !seen.has(route.to) && route.to !== end,
          )
          .map((route) => route.to),
      ),
    ].sort();
    for (const id of next) seen.add(id);
    order.push(...next);
    frontier = next;
  }
  const unreached = [...read.tasks.keys()].filter((id) => !seen.has(id)).sort();
  return [...order, ...unreached];
}

/** The ids of the tasks with a route into `id`, itself and the run's start aside. */
function predecessorsOf(read: ReadGraph, id: string): string[] {
  return [
    ...new Set(
      read.routes
        .filter((route) => route.to === id && route.from !== id && route.from !== start)
        .map((route) => route.from),
    ),
  ].sort();
}

/**
 * The step codes the task `id` comes after: walking back along routes from it, the first task on
 * each path that does a step, through tasks that do none.
 */
function stepsBefore(read: ReadGraph, id: string): string[] {
  const codes = new Set<string>();
  const seen = new Set([id]);
  const pending = predecessorsOf(read, id);
  for (let task = pending.pop(); task !== undefined; task = pending.pop()) {
    if (seen.has(task)) continue;
    seen.add(task);
    const code = read.tasks.get(task)?.step?.code;
    if (code !== undefined) codes.add(code);
    else pending.push(...predecessorsOf(read, task));
  }
  return [...codes];
}

/** Every step code the task `id` comes after, however far back. */
function allStepsBefore(read: ReadGraph, id: string): Set<string> {
  const codes = new Set<string>();
  const seen = new Set([id]);
  const pending = predecessorsOf(read, id);
  for (let task = pending.pop(); task !== undefined; task = pending.pop()) {
    if (seen.has(task)) continue;
    seen.add(task);
    const code = read.tasks.get(task)?.step?.code;
    if (code !== undefined) codes.add(code);
    pending.push(...predecessorsOf(read, task));
  }
  return codes;
}

/**
 * The steps the task `id` comes after, less any one another of them comes after, unless that one
 * also comes after it, as on a loop.
 */
function nearestStepsBefore(read: ReadGraph, id: string): string[] {
  const direct = stepsBefore(read, id);
  const taskOf = new Map(
    [...read.tasks].flatMap(([task, metadata]) =>
      metadata.step === undefined ? [] : [[metadata.step.code, task] as const],
    ),
  );
  const before = new Map(
    direct.map((code) => [code, allStepsBefore(read, taskOf.get(code) ?? '')]),
  );
  return direct.filter(
    (code) =>
      !direct.some(
        (other) =>
          other !== code &&
          before.get(other)?.has(code) === true &&
          before.get(code)?.has(other) !== true,
      ),
  );
}

/** The tasks of `read` in the order a run reaches them, each with the tasks routing into it. */
function describeTasks(read: ReadGraph): DescribedTask[] {
  return orderTasks(read).flatMap((id): DescribedTask[] => {
    const metadata = read.tasks.get(id);
    if (metadata === undefined) return [];
    const needs = predecessorsOf(read, id);
    const step = metadata.step === undefined ? {} : { step: metadata.step };
    if (metadata.kind === 'subgraph') {
      return 'problem' in metadata.inside
        ? []
        : [{ id, kind: 'subgraph', needs, ...step, inside: metadata.inside }];
    }
    if (metadata.kind === 'run') return [{ id, kind: metadata.kind, needs, ...step }];
    return [
      {
        id,
        kind: 'agent',
        performer: metadata.performer,
        needs,
        ...step,
        instructionsSha256: sha256(metadata.instructions),
        replySchema: metadata.replySchema,
        ...(metadata.pin === undefined ? {} : { pin: metadata.pin }),
        ...(metadata.profileHint === undefined ? {} : { profileHint: metadata.profileHint }),
      },
    ];
  });
}

/** The joins of `read` as a description holds them: left out when there are none. */
const describeJoins = ({ joins }: ReadGraph) => (joins.length === 0 ? {} : { joins });

/** What is inside a subgraph as data, or the problem {@link readGraph} finds. */
export function describeInside(
  graph: Omit<WorkflowGraph, 'compile'>,
): DescribedInside | { readonly problem: string } {
  const read = readGraph(graph);
  return 'problem' in read
    ? read
    : { tasks: describeTasks(read), routes: read.routes, ...describeJoins(read) };
}

/**
 * `workflow` as data, as {@link WorkflowDescription} says, its graph built over `sdk` and read by
 * {@link readGraph}, which may refuse it; no task runs. Tasks come in the order a run reaches them,
 * each with the tasks routing into it as `needs`; each step comes after the nearest steps before
 * it; `routes` lists every way between tasks and `joins` each join; the digest covers all of it.
 */
export function describeGraphWorkflow<Sdk>(
  workflow: GraphWorkflow<Sdk>,
  sdk: Sdk,
): { readonly description: WorkflowDescription } | { readonly problem: string } {
  const read = readGraph(workflow.build(sdk));
  if ('problem' in read) return { problem: `workflow ${workflow.name}: ${read.problem}` };
  const tasks = describeTasks(read);
  const stepOrder = tasks.flatMap((task) => (task.step === undefined ? [] : [task.step.code]));
  const steps = tasks.flatMap((task): DescribedStep[] =>
    task.step === undefined
      ? []
      : [
          {
            code: task.step.code,
            title: task.step.title,
            task: task.id,
            after: nearestStepsBefore(read, task.id).sort(
              (left, right) => stepOrder.indexOf(left) - stepOrder.indexOf(right),
            ),
          },
        ],
  );
  const described = {
    name: workflow.name,
    description: workflow.description,
    inputs: workflow.inputs,
    tasks,
    steps,
    routes: read.routes,
    ...describeJoins(read),
    ...(workflow.revision === undefined ? {} : { revision: workflow.revision }),
  };
  return { description: { ...described, digest: sha256(canonicalJson(described)) } };
}

/** An SDK that refuses every use, which a graph is built over to be read without running. */
const refusingSdk: unknown = new Proxy(
  {},
  {
    get(_target, member) {
      throw new Error(`the workflow used the SDK (${String(member)}) while its graph was built`);
    },
  },
);

/** What a workflow says of itself without its graph: its name, description, inputs and revision. */
export type WorkflowHeading = Omit<GraphWorkflow<unknown>, 'build'>;

/**
 * The heading of the workflow `value` declares, as a module of a repository's `puni-workflows`
 * exports it by default, or what is wrong with its shape: a name of lower-case words joined by
 * hyphens, a description, inputs each with a description, a `build` function, and a
 * whole-number `revision` if any. It reads values only, so it judges a module's source read
 * without running it as well as the module loaded.
 */
export function readWorkflowHeading(
  value: unknown,
): { readonly heading: WorkflowHeading } | { readonly problem: string } {
  if (!isObject(value)) return { problem: 'exports no workflow by default' };
  const { name, description, inputs, build, revision } = value;
  if (typeof name !== 'string' || !/^[a-z][a-z0-9-]*$/u.test(name)) {
    return { problem: 'has no name of lower-case words joined by hyphens' };
  }
  if (typeof description !== 'string') return { problem: `workflow ${name} has no description` };
  const described = (input: unknown) => isObject(input) && typeof input['description'] === 'string';
  if (!isObject(inputs) || !Object.values(inputs).every(described)) {
    return { problem: `workflow ${name} has inputs without a description each` };
  }
  if (typeof build !== 'function') return { problem: `workflow ${name} has no build function` };
  if (revision !== undefined && !(typeof revision === 'number' && Number.isInteger(revision))) {
    return { problem: `workflow ${name} has a revision that is not a whole number` };
  }
  return {
    heading: {
      name,
      description,
      ...(revision === undefined ? {} : { revision }),
      inputs: Object.fromEntries(
        Object.entries(inputs).flatMap(([input, declared]) =>
          isObject(declared) && typeof declared['description'] === 'string'
            ? [
                [
                  input,
                  { description: declared['description'], optional: declared['optional'] === true },
                ],
              ]
            : [],
        ),
      ),
    },
  };
}

/**
 * The workflow on LangGraph `value` declares, as a module of a repository's `puni-workflows`
 * exports it by default, or what is wrong with it: its heading, as {@link readWorkflowHeading}
 * judges it, then its graph, built over an SDK that refuses every use and read by
 * {@link readGraph}.
 */
export function readGraphWorkflow(
  value: unknown,
): { readonly workflow: GraphWorkflow<unknown> } | { readonly problem: string } {
  const heading = readWorkflowHeading(value);
  if ('problem' in heading) return heading;
  const { name } = heading.heading;
  const build: unknown = isObject(value) ? value['build'] : undefined;
  if (typeof build !== 'function') return { problem: `workflow ${name} has no build function` };
  const workflow: GraphWorkflow<unknown> = {
    ...heading.heading,
    build: (sdk) => {
      const graph: unknown = Reflect.apply(build, value, [sdk]);
      if (!isWorkflowGraph(graph)) throw new Error(`workflow ${name} built no StateGraph`);
      return graph;
    },
  };
  try {
    const read = describeGraphWorkflow(workflow, refusingSdk);
    return 'problem' in read ? read : { workflow };
  } catch (cause) {
    return {
      problem: `workflow ${name} cannot be built: ${cause instanceof Error ? cause.message : String(cause)}`,
    };
  }
}

/** Whether `value` has the members of a {@link WorkflowGraph}. */
function isWorkflowGraph(value: unknown): value is WorkflowGraph {
  return (
    isObject(value) &&
    isObject(value['nodes']) &&
    value['edges'] instanceof Set &&
    isObject(value['branches']) &&
    value['waitingEdges'] instanceof Set &&
    typeof value['compile'] === 'function'
  );
}

/**
 * The specifier a repository's workflow module imports puni's authoring API by: puni serves it
 * from its own copy, as `workflowAuthoring`, to every module it loads.
 */
export const workflowAuthoringSpecifier = '@puni-01/puni/workflow';
