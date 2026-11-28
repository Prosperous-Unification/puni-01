import { isAbsolute, resolve } from 'node:path';
import { describeCause } from '@puni-monorepo/shared-failures';
import type { Env } from '@puni-monorepo/shared-service';
import { Ajv, type ValidateFunction } from 'ajv';
import {
  discoverValidateAndCaptureDag,
  materializeMultiEntryDagInputFromRecordCatalog,
} from 'configurable-tree-traversal';
import type {
  AgentTask,
  AgentTicket,
  TaskContext,
  WorkflowAnswer,
  WorkflowDefinition,
  WorkflowEngine,
  WorkflowState,
  WorkflowStates,
  WorkflowTask,
} from './contract';
import { refuseWorkflow } from './failures';

/** The value `record` holds under `key` itself, never one it inherits, such as `constructor`. */
function own<Value>(record: Readonly<Record<string, Value>>, key: string): Value | undefined {
  return Object.hasOwn(record, key) ? record[key] : undefined;
}

/** Whether `task` is handed to an agent rather than run by the workflow. */
function isAgentTask<Sdk>(task: WorkflowTask<Sdk>): task is AgentTask<Sdk> {
  return 'agent' in task;
}

/** `value` as the state file will hold it: what JSON keeps of it, `undefined` becoming `null`. */
function asJson(value: unknown): unknown {
  return value === undefined ? null : (JSON.parse(JSON.stringify(value)) as unknown);
}

/** The graph of `definition` as one string: each task id with its needs, in a fixed order. */
function digestGraph<Sdk>(definition: WorkflowDefinition<Sdk>): string {
  return JSON.stringify(
    Object.entries(definition.tasks)
      .map(([id, task]) => [id, [...(task.needs ?? [])].sort()] as const)
      .sort(([a], [b]) => (a < b ? -1 : 1)),
  );
}

/**
 * The validated task graph of `definition`. A task needing one the workflow does not have, or
 * tasks needing each other in a cycle, is refused naming them.
 */
function prepareGraph<Sdk>(definition: WorkflowDefinition<Sdk>) {
  const ids = Object.keys(definition.tasks);
  for (const [id, task] of Object.entries(definition.tasks)) {
    const unknown = (task.needs ?? []).filter((need) => !ids.includes(need));
    if (unknown.length > 0) {
      refuseWorkflow(
        `the workflow ${definition.name} task ${id} needs ${unknown.join(', ')}, which it has no task for`,
      );
    }
  }
  const prepared = discoverValidateAndCaptureDag(
    materializeMultiEntryDagInputFromRecordCatalog(ids, {
      selectVertexId: (id) => id,
      selectWorkPrerequisiteVertexIds: (id) => own(definition.tasks, id)?.needs ?? [],
    }),
  );
  if (prepared.kind === 'invalid') {
    const blocked = prepared.issues.flatMap((issue) =>
      issue.kind === 'milestoneDependencyStall'
        ? issue.diagnostics.blockedVertexPrerequisiteReports.flatMap((report) =>
            'vertexId' in report && typeof report.vertexId === 'string' ? [report.vertexId] : [],
          )
        : [],
    );
    refuseWorkflow(
      `the workflow ${definition.name} has tasks that need each other in a cycle: ${[...new Set(blocked)].join(', ')}; a task may need only tasks that do not need it`,
    );
  }
  return prepared.validatedTopology;
}

/** The inputs of a new run of `definition`: every one it requires, and none it does not know. */
function judgeInputs<Sdk>(
  definition: WorkflowDefinition<Sdk>,
  inputs: Readonly<Record<string, string>>,
): void {
  const known = Object.keys(definition.inputs);
  const unknown = Object.keys(inputs).filter((name) => !known.includes(name));
  if (unknown.length > 0) {
    refuseWorkflow(
      `the workflow ${definition.name} has no input ${unknown.join(', ')}; its inputs: ${known.join(', ') || 'none'}`,
    );
  }
  const missing = known.filter(
    (name) => own(definition.inputs, name)?.optional !== true && own(inputs, name) === undefined,
  );
  if (missing.length > 0) {
    refuseWorkflow(`the workflow ${definition.name} needs the input ${missing.join(', ')}`);
  }
}

/** The workspace root of `env`, refused unless absolute, so no path resolves against the process. */
function workspaceOf(env: Env): string {
  if (!isAbsolute(env.workspace.root)) {
    refuseWorkflow(`the env's workspace root ${env.workspace.root} is not an absolute path`);
  }
  return env.workspace.root;
}

/**
 * The {@link WorkflowEngine} over `workflowStates`. Each step holds the run's lock and rebuilds
 * its frontier from the outputs its state holds: no code is replayed, so a task's code may change
 * between steps as long as the graph does not, which the state's digest of it checks. Ready
 * tasks the workflow runs itself run one at a time, each output written before the next starts.
 * A task that throws ends the step as `failed`, its attempt and reason in the state, and runs
 * again on the next step. When only agent tasks are ready, the step answers them. A reply must
 * meet its task's JSON Schema, then its judge; a refused reply changes nothing.
 */
export function createWorkflowEngine({
  workflowStates,
}: {
  readonly workflowStates: WorkflowStates;
}): WorkflowEngine {
  const ajv = new Ajv({ allErrors: true });
  const validators = new WeakMap<object, ValidateFunction>();

  /** Why `reply` does not meet `schema`, or `undefined` when it does. */
  function judgeSchema(schema: Readonly<Record<string, unknown>>, reply: unknown) {
    let validate = validators.get(schema);
    if (validate === undefined) {
      validate = ajv.compile(schema);
      validators.set(schema, validate);
    }
    return validate(reply)
      ? undefined
      : `the reply does not meet its schema: ${ajv.errorsText(validate.errors)}`;
  }

  /** The context a task of the run sees, its env the run's but for this step's host. */
  function contextOf<Sdk>(
    definition: WorkflowDefinition<Sdk>,
    puni: Sdk,
    step: Env,
    state: WorkflowState,
    task: string,
  ): TaskContext<Sdk> {
    return {
      puni,
      inputs: state.inputs,
      outputs: state.outputs,
      env: {
        ...state.env,
        host: step.host,
        run: { workflow: definition.name, task, attempt: own(state.attempts, task) ?? 1 },
      },
    };
  }

  /** The tasks ready in the run `state` holds, found without running any. */
  function readyTasks(topology: ReturnType<typeof prepareGraph>, state: WorkflowState): string[] {
    const boundary = topology
      .createExternalWorkSession({
        acceptedCompletedWorkVertexIds: new Set(Object.keys(state.outputs)),
      })
      .runUntilWorkBoundary();
    return boundary.kind === 'awaitingSettlement'
      ? boundary.workSettlementTickets.map((ticket) => ticket.vertexId)
      : [];
  }

  /** The tickets of the agent tasks among `ready`, each with its input from the run so far. */
  async function agentTickets<Sdk>(
    definition: WorkflowDefinition<Sdk>,
    puni: Sdk,
    step: Env,
    state: WorkflowState,
    ready: readonly string[],
  ): Promise<AgentTicket[]> {
    const tickets: AgentTicket[] = [];
    for (const id of ready) {
      const task = own(definition.tasks, id);
      if (task === undefined || !isAgentTask(task)) continue;
      const input: unknown = Object.hasOwn(state.again, id)
        ? own(state.again, id)
        : await task.agent.input(contextOf(definition, puni, step, state, id));
      tickets.push({
        task: id,
        instructions: task.agent.instructions,
        input: asJson(input),
        replySchema: task.agent.reply.schema,
      });
    }
    return tickets;
  }

  /** Runs every ready run task, then answers where the run stands. */
  async function advance<Sdk>(
    definition: WorkflowDefinition<Sdk>,
    puni: Sdk,
    step: Env,
    path: string,
    begun: WorkflowState,
  ): Promise<WorkflowAnswer> {
    const topology = prepareGraph(definition);
    let state = begun;
    for (;;) {
      const ready = readyTasks(topology, state);
      if (ready.length === 0) return { status: 'done', outputs: state.outputs };
      let runnable: { readonly id: string; readonly task: WorkflowTask<Sdk> } | undefined;
      for (const id of ready) {
        const task = own(definition.tasks, id);
        if (task !== undefined && !isAgentTask(task)) {
          runnable = { id, task };
          break;
        }
      }
      if (runnable === undefined || isAgentTask(runnable.task)) {
        return {
          status: 'needs_agent',
          tasks: await agentTickets(definition, puni, step, state, ready),
        };
      }
      const { id, task } = runnable;
      const attempt = (own(state.attempts, id) ?? 0) + 1;
      state = { ...state, attempts: { ...state.attempts, [id]: attempt } };
      workflowStates.write(path, state);
      let output: unknown;
      try {
        output = asJson(await task.run(contextOf(definition, puni, step, state, id)));
      } catch (cause) {
        const failure = { attempt, reason: describeCause(cause) };
        workflowStates.write(path, { ...state, failures: { ...state.failures, [id]: failure } });
        return { status: 'failed', task: id, ...failure };
      }
      const failures = Object.fromEntries(
        Object.entries(state.failures).filter(([failed]) => failed !== id),
      );
      state = { ...state, outputs: { ...state.outputs, [id]: output }, failures };
      workflowStates.write(path, state);
    }
  }

  /** The state at `path`, refused when it is a run of another workflow or of another graph. */
  function readRun<Sdk>(definition: WorkflowDefinition<Sdk>, path: string): WorkflowState {
    const state = workflowStates.read(path);
    if (state.workflow !== definition.name) {
      refuseWorkflow(
        `the workflow state ${path} is a run of ${state.workflow}, not ${definition.name}`,
      );
    }
    if (state.graph !== digestGraph(definition)) {
      refuseWorkflow(
        `the workflow ${definition.name} changed its tasks or their needs since the run ${path} started; start a new run`,
      );
    }
    return state;
  }

  return {
    workflowOf: (env, statePath) =>
      workflowStates.read(resolve(workspaceOf(env), statePath)).workflow,
    async start(definition, puni, { inputs, env, state: statePath }) {
      prepareGraph(definition);
      judgeInputs(definition, inputs);
      const path = resolve(workspaceOf(env), statePath);
      const state: WorkflowState = {
        version: 1,
        workflow: definition.name,
        graph: digestGraph(definition),
        inputs,
        env,
        outputs: {},
        attempts: {},
        again: {},
        failures: {},
      };
      workflowStates.create(path, state);
      return workflowStates.locked(path, () => advance(definition, puni, env, path, state));
    },
    async next(definition, puni, env, statePath) {
      const path = resolve(workspaceOf(env), statePath);
      return workflowStates.locked(path, () =>
        advance(definition, puni, env, path, readRun(definition, path)),
      );
    },
    async submit(definition, puni, env, { state: statePath, task, reply }) {
      const path = resolve(workspaceOf(env), statePath);
      return workflowStates.locked(path, async () => {
        const state = readRun(definition, path);
        const declared = own(definition.tasks, task);
        if (declared === undefined || !isAgentTask(declared)) {
          refuseWorkflow(`the workflow ${definition.name} has no agent task ${task}`);
        }
        if (Object.hasOwn(state.outputs, task)) {
          refuseWorkflow(`the task ${task} of this run already has its reply`);
        }
        const ready = readyTasks(prepareGraph(definition), state);
        if (!ready.includes(task)) {
          refuseWorkflow(
            `the task ${task} is not waiting for a reply: a task it needs is not done`,
          );
        }
        const schemaProblem = judgeSchema(declared.agent.reply.schema, reply);
        const { judge } = declared.agent.reply;
        const judgement =
          schemaProblem !== undefined
            ? ({ kind: 'refused', reason: schemaProblem } as const)
            : judge === undefined
              ? ({ kind: 'accepted', value: reply } as const)
              : await judge(reply, contextOf(definition, puni, env, state, task));
        if (judgement.kind === 'refused') {
          return {
            status: 'needs_agent',
            tasks: await agentTickets(definition, puni, env, state, ready),
            refused: { task, reason: judgement.reason },
          };
        }
        const attempts = { ...state.attempts, [task]: (own(state.attempts, task) ?? 0) + 1 };
        const again = Object.fromEntries(
          Object.entries(state.again).filter(([handedOut]) => handedOut !== task),
        );
        const next: WorkflowState =
          judgement.kind === 'again'
            ? { ...state, attempts, again: { ...again, [task]: asJson(judgement.input) } }
            : {
                ...state,
                attempts,
                again,
                outputs: { ...state.outputs, [task]: asJson(judgement.value) },
              };
        workflowStates.write(path, next);
        return advance(definition, puni, env, path, next);
      });
    },
  };
}
