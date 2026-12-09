import type { BaseCheckpointSaver } from '@langchain/langgraph-checkpoint';
import type {
  PuniDescribedSubgraph,
  PuniDescribedJoin,
  PuniDescribedRoute,
  PuniDescribedWbsStep,
  PuniDescribedTask,
  PuniWorkflowDescription,
} from './contract';
import { judgeGraphShape } from './graph-shape';
import type { PuniGraphTaskMetadata } from './graph-tasks';
import { isStepCode } from './definition';
import { isTaskVisits } from './task-visits';
import { sortedJoins, sortedRoutes } from './graph-routes';
import { sha256 } from './sha256';
import { isObject, readWorkflowHeading, type PuniWorkflowHeading } from './workflow-heading';
import { PuniWorkflowDefective } from './failures';
import { describeCause } from '@puni-monorepo/shared-failures';

export function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, member: unknown) =>
    typeof member === 'object' && member !== null && !Array.isArray(member)
      ? Object.fromEntries(
          Object.entries(member).sort(([left], [right]) => (left < right ? -1 : 1)),
        )
      : member,
  );
}

const start = '__start__';
const end = '__end__';

export interface PuniWorkflowGraph {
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
  compile(options: { readonly checkpointer: BaseCheckpointSaver }): PuniCompiledWorkflowGraph;
}

export interface PuniCompiledWorkflowGraph {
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

/** `build` must not call the SDK: a workflow is described over one that refuses every use. */
export interface PuniGraphWorkflow<
  Sdk,
  Graph extends PuniWorkflowGraph = PuniWorkflowGraph,
> extends PuniWorkflowHeading {
  build(sdk: Sdk): Graph;
}

function isInside(value: unknown): value is PuniDescribedSubgraph | { readonly problem: string } {
  return (
    isObject(value) &&
    (typeof value['problem'] === 'string' ||
      (Array.isArray(value['tasks']) && Array.isArray(value['routes'])))
  );
}

function taskMetadataOf(value: unknown): PuniGraphTaskMetadata | undefined {
  if (!isObject(value) || !isObject(value['puni'])) return undefined;
  const puni = value['puni'];
  const step = puni['step'];
  const stepPart =
    isObject(step) && typeof step['code'] === 'string' && typeof step['title'] === 'string'
      ? { step: { code: step['code'], title: step['title'] } }
      : {};
  const visits = puni['visits'];
  const visitsPart = isTaskVisits(visits) ? { visits } : {};
  if (puni['kind'] === 'run') return { kind: 'run', ...stepPart, ...visitsPart };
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
      ...visitsPart,
      ...(puni['thenItself'] === true ? { thenItself: true } : {}),
      instructions: puni['instructions'],
      replySchema: puni['replySchema'],
    };
  }
  return undefined;
}

interface ReadGraph {
  readonly tasks: ReadonlyMap<string, PuniGraphTaskMetadata>;
  readonly routes: readonly PuniDescribedRoute[];
  readonly joins: readonly PuniDescribedJoin[];
}

/** Refuses a static edge or branch out of a handed-out task, which LangGraph would follow on each of its rounds. */
function readGraph(
  graph: Omit<PuniWorkflowGraph, 'compile'>,
): ReadGraph | { readonly problem: string } {
  const tasks = new Map<string, PuniGraphTaskMetadata>();
  for (const [id, node] of Object.entries(graph.nodes)) {
    const metadata = taskMetadataOf(node.metadata);
    if (metadata === undefined) {
      return {
        problem: `the node ${id} was not made by createTask, createAgentTask or createSubgraphTask`,
      };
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
  const routes: PuniDescribedRoute[] = [];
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
      const reasons = new Map<string, string[]>();
      for (const [reason, to] of Object.entries(branch.ends)) {
        const named = reasons.get(to) ?? [];
        if (reason !== to) named.push(reason);
        reasons.set(to, named);
      }
      for (const [to, when] of reasons) {
        routes.push({
          from,
          to,
          conditional: true,
          ...(when.length === 0 ? {} : { when: when.sort() }),
        });
      }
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
  const read = { tasks, routes: sortedRoutes(routes), joins: sortedJoins(graph.waitingEdges) };
  const unsound = judgeGraphShape(read);
  return unsound === undefined ? read : { problem: unsound.message };
}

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

function predecessorsOf(read: ReadGraph, id: string): string[] {
  return [
    ...new Set(
      read.routes
        .filter((route) => route.to === id && route.from !== id && route.from !== start)
        .map((route) => route.from),
    ),
  ].sort();
}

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

/** A step another of them comes after is dropped, unless it also comes after that one, as on a loop. */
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

function describeTasks(read: ReadGraph): PuniDescribedTask[] {
  return orderTasks(read).flatMap((id): PuniDescribedTask[] => {
    const metadata = read.tasks.get(id);
    if (metadata === undefined) return [];
    const needs = predecessorsOf(read, id);
    const step = metadata.step === undefined ? {} : { step: metadata.step };
    if (metadata.kind === 'subgraph') {
      return 'problem' in metadata.inside
        ? []
        : [{ id, kind: 'subgraph', needs, ...step, inside: metadata.inside }];
    }
    const visits = metadata.visits === undefined ? {} : { visits: metadata.visits };
    if (metadata.kind === 'run') return [{ id, kind: metadata.kind, needs, ...step, ...visits }];
    return [
      {
        id,
        kind: 'agent',
        performer: metadata.performer,
        needs,
        ...step,
        ...visits,
        instructionsSha256: sha256(metadata.instructions),
        replySchema: metadata.replySchema,
        ...(metadata.pin === undefined ? {} : { pin: metadata.pin }),
        ...(metadata.profileHint === undefined ? {} : { profileHint: metadata.profileHint }),
      },
    ];
  });
}

const describeJoins = ({ joins }: ReadGraph) => (joins.length === 0 ? {} : { joins });

export function describeInside(
  graph: Omit<PuniWorkflowGraph, 'compile'>,
): PuniDescribedSubgraph | { readonly problem: string } {
  const read = readGraph(graph);
  return 'problem' in read
    ? read
    : { tasks: describeTasks(read), routes: read.routes, ...describeJoins(read) };
}

export function describeGraphWorkflow<Sdk>(
  workflow: PuniGraphWorkflow<Sdk>,
  sdk: Sdk,
): { readonly description: PuniWorkflowDescription } | { readonly problem: string } {
  const read = readGraph(workflow.build(sdk));
  if ('problem' in read) return { problem: `workflow ${workflow.name}: ${read.problem}` };
  const tasks = describeTasks(read);
  const stepOrder = tasks.flatMap((task) => (task.step === undefined ? [] : [task.step.code]));
  const steps = tasks.flatMap((task): PuniDescribedWbsStep[] =>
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

const refusingSdk: unknown = new Proxy(
  {},
  {
    get(_target, member) {
      throw new PuniWorkflowDefective({
        details: {
          reason: `the workflow used the SDK (${String(member)}) while its graph was built`,
        },
      });
    },
  },
);

export function readGraphWorkflow(
  value: unknown,
): { readonly workflow: PuniGraphWorkflow<unknown> } | { readonly problem: string } {
  const heading = readWorkflowHeading(value);
  if ('problem' in heading) return heading;
  const { name } = heading.heading;
  const build: unknown = isObject(value) ? value['build'] : undefined;
  if (typeof build !== 'function') return { problem: `workflow ${name} has no build function` };
  const workflow: PuniGraphWorkflow<unknown> = {
    ...heading.heading,
    build: (sdk) => {
      const graph: unknown = Reflect.apply(build, value, [sdk]);
      if (!isWorkflowGraph(graph))
        throw new PuniWorkflowDefective({
          details: { reason: `workflow ${name} built no StateGraph` },
        });
      return graph;
    },
  };
  try {
    const read = describeGraphWorkflow(workflow, refusingSdk);
    return 'problem' in read ? read : { workflow };
  } catch (cause) {
    return {
      problem: `workflow ${name} cannot be built: ${describeCause(cause)}`,
    };
  }
}

function isWorkflowGraph(value: unknown): value is PuniWorkflowGraph {
  return (
    isObject(value) &&
    isObject(value['nodes']) &&
    value['edges'] instanceof Set &&
    isObject(value['branches']) &&
    value['waitingEdges'] instanceof Set &&
    typeof value['compile'] === 'function'
  );
}

export const workflowAuthoringSpecifier = '@puni-01/puni/workflow';
