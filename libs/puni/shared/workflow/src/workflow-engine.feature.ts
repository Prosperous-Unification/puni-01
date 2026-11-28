import { resolve } from 'node:path';
import type { Env } from '@puni-monorepo/shared-service';
import {
  discoverValidateAndCaptureDag,
  materializeMultiEntryDagInputFromRecordCatalog,
} from 'configurable-tree-traversal';
import type {
  AgentTask,
  AgentTicket,
  WorkflowAnswer,
  WorkflowDefinition,
  WorkflowEngine,
  WorkflowState,
  WorkflowStates,
  WorkflowTask,
} from './contract';
import { refuseWorkflow } from './failures';

/** Whether `task` is handed to an agent rather than run by the workflow. */
function isAgentTask<Sdk>(task: WorkflowTask<Sdk>): task is AgentTask {
  return 'agent' in task;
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
      selectWorkPrerequisiteVertexIds: (id) => definition.tasks[id]?.needs ?? [],
    }),
  );
  if (prepared.kind === 'invalid') {
    refuseWorkflow(
      `the workflow ${definition.name} has tasks that need each other in a cycle; a task may need only tasks that do not need it`,
    );
  }
  return prepared.validatedTopology;
}

/** The tasks of `definition` ready in the run `state` holds, found without running any. */
function readyTasks<Sdk>(definition: WorkflowDefinition<Sdk>, state: WorkflowState): string[] {
  const boundary = prepareGraph(definition)
    .createExternalWorkSession({
      acceptedCompletedWorkVertexIds: new Set(Object.keys(state.outputs)),
    })
    .runUntilWorkBoundary();
  return boundary.kind === 'awaitingSettlement'
    ? boundary.workSettlementTickets.map((ticket) => ticket.vertexId)
    : [];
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
    (name) => definition.inputs[name]?.optional !== true && inputs[name] === undefined,
  );
  if (missing.length > 0) {
    refuseWorkflow(`the workflow ${definition.name} needs the input ${missing.join(', ')}`);
  }
}

/**
 * The {@link WorkflowEngine} over `workflowStates`. Each step rebuilds the run's frontier from the
 * outputs its state holds: no code is replayed, so a task's code may change between steps as long
 * as the graph does not. Ready tasks the workflow runs itself run one at a time, each output
 * written to the state before the next starts; when only agent tasks are ready, the step answers
 * them. A task that throws propagates, its attempt counted and its output not accepted, so the
 * next step runs it again.
 */
export function createWorkflowEngine({
  workflowStates,
}: {
  readonly workflowStates: WorkflowStates;
}): WorkflowEngine {
  async function advance<Sdk>(
    definition: WorkflowDefinition<Sdk>,
    puni: Sdk,
    path: string,
    begun: WorkflowState,
  ): Promise<WorkflowAnswer> {
    const topology = prepareGraph(definition);
    let state = begun;
    for (;;) {
      const session = topology.createExternalWorkSession({
        acceptedCompletedWorkVertexIds: new Set(Object.keys(state.outputs)),
      });
      const boundary = session.runUntilWorkBoundary();
      if (boundary.kind !== 'awaitingSettlement') return { status: 'done', outputs: state.outputs };
      const ready = boundary.workSettlementTickets.map((ticket) => ticket.vertexId);
      const runnable = ready.find((id) => {
        const task = definition.tasks[id];
        return task !== undefined && !isAgentTask(task);
      });
      if (runnable === undefined) {
        return { status: 'needs_agent', tasks: agentTickets(definition, state, ready) };
      }
      const task = definition.tasks[runnable];
      if (task === undefined || isAgentTask(task)) continue;
      const attempt = (state.attempts[runnable] ?? 0) + 1;
      state = { ...state, attempts: { ...state.attempts, [runnable]: attempt } };
      workflowStates.write(path, state);
      const output: unknown = await task.run({
        puni,
        inputs: state.inputs,
        outputs: state.outputs,
        env: runEnv(definition, state, runnable),
      });
      state = { ...state, outputs: { ...state.outputs, [runnable]: output ?? null } };
      workflowStates.write(path, state);
    }
  }

  /** The tickets of the agent tasks among `ready`, each with its input from the run so far. */
  function agentTickets<Sdk>(
    definition: WorkflowDefinition<Sdk>,
    state: WorkflowState,
    ready: readonly string[],
  ): AgentTicket[] {
    return ready.flatMap((id) => {
      const task = definition.tasks[id];
      if (task === undefined || !isAgentTask(task)) return [];
      return [
        {
          task: id,
          instructions: task.agent.instructions,
          input: task.agent.input({
            inputs: state.inputs,
            outputs: state.outputs,
            env: runEnv(definition, state, id),
          }),
          replySchema: task.agent.reply.schema,
        },
      ];
    });
  }

  /** The env a task of the run calls the SDK with: the run's, naming the task and attempt. */
  function runEnv<Sdk>(
    definition: WorkflowDefinition<Sdk>,
    state: WorkflowState,
    task: string,
  ): Env {
    return {
      ...state.env,
      run: { workflow: definition.name, task, attempt: state.attempts[task] ?? 1 },
    };
  }

  /** The state at `path`, refused when it is a run of another workflow. */
  function readRun<Sdk>(definition: WorkflowDefinition<Sdk>, path: string): WorkflowState {
    const state = workflowStates.read(path);
    if (state.workflow !== definition.name) {
      refuseWorkflow(
        `the workflow state ${path} is a run of ${state.workflow}, not ${definition.name}`,
      );
    }
    return state;
  }

  return {
    workflowOf: (env, statePath) =>
      workflowStates.read(resolve(env.workspace.root, statePath)).workflow,
    async start(definition, puni, { inputs, env, state: statePath }) {
      prepareGraph(definition);
      judgeInputs(definition, inputs);
      const path = resolve(env.workspace.root, statePath);
      const state: WorkflowState = {
        version: 1,
        workflow: definition.name,
        inputs,
        env,
        outputs: {},
        attempts: {},
      };
      workflowStates.create(path, state);
      return advance(definition, puni, path, state);
    },
    async next(definition, puni, env, statePath) {
      const path = resolve(env.workspace.root, statePath);
      return advance(definition, puni, path, readRun(definition, path));
    },
    async submit(definition, puni, env, { state: statePath, task, reply }) {
      const path = resolve(env.workspace.root, statePath);
      const state = readRun(definition, path);
      const declared = definition.tasks[task];
      if (declared === undefined || !isAgentTask(declared)) {
        refuseWorkflow(`the workflow ${definition.name} has no agent task ${task}`);
      }
      if (task in state.outputs) {
        refuseWorkflow(`the task ${task} of this run already has its reply`);
      }
      if (!readyTasks(definition, state).includes(task)) {
        refuseWorkflow(`the task ${task} is not waiting for a reply: a task it needs is not done`);
      }
      const judgement = declared.agent.reply.judge(reply);
      if (!judgement.accepted) {
        return {
          status: 'needs_agent',
          tasks: agentTickets(definition, state, readyTasks(definition, state)),
          refused: { task, reason: judgement.reason },
        };
      }
      const accepted: WorkflowState = {
        ...state,
        outputs: { ...state.outputs, [task]: judgement.value ?? null },
        attempts: { ...state.attempts, [task]: (state.attempts[task] ?? 0) + 1 },
      };
      workflowStates.write(path, accepted);
      return advance(definition, puni, path, accepted);
    },
  };
}
