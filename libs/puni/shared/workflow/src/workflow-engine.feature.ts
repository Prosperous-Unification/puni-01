import { isAbsolute, resolve } from 'node:path';
import { describeCause } from '@puni-monorepo/shared-failures';
import type { Env } from '@puni-monorepo/shared-service';
import { Ajv, type ValidateFunction } from 'ajv';
import type {
  AgentTask,
  AgentTicket,
  TaskContext,
  TaskReading,
  WorkflowAnswer,
  WorkflowDefinition,
  WorkflowEngine,
  WorkflowRequirements,
  WorkflowRunReport,
  WorkflowState,
  WorkflowStates,
  WorkflowTask,
} from './contract';
import { judgeGraph, own, prepareGraph } from './definition';
import { describeWorkflow } from './description';
import { isTaskBlocked, refuseWorkflow } from './failures';
import {
  answerFor,
  attemptsAt,
  ended,
  judgeSubject,
  openAttempt,
  withAttempt,
} from './run-attempts';

/** Whether `task` is handed to an agent rather than run by the workflow. */
function isAgentTask<Sdk>(task: WorkflowTask<Sdk>): task is AgentTask<Sdk> {
  return 'agent' in task;
}

/** `value` as the state file will hold it: what JSON keeps of it, `undefined` becoming `null`. */
function asJson(value: unknown): unknown {
  return value === undefined ? null : (JSON.parse(JSON.stringify(value)) as unknown);
}

/**
 * The graph of `definition` as one string: each task id with its needs and the code of the step
 * it does, in a fixed order, so a run's attempts never move to another step.
 */
function digestGraph<Sdk>(definition: WorkflowDefinition<Sdk>): string {
  return JSON.stringify(
    Object.entries(definition.tasks)
      .map(([id, task]) => [id, [...(task.needs ?? [])].sort(), task.step?.code ?? null] as const)
      .sort(([a], [b]) => (a < b ? -1 : 1)),
  );
}

/**
 * The validated task graph of `definition`. A task needing one the workflow does not have, or
 * tasks needing each other in a cycle, is refused naming them, as {@link judgeGraph} says.
 */
function topologyOf<Sdk>(definition: WorkflowDefinition<Sdk>) {
  const problem = judgeGraph(definition);
  const prepared = prepareGraph(definition);
  if (problem !== undefined || prepared.kind === 'invalid') {
    refuseWorkflow(problem ?? `the workflow ${definition.name} has an invalid graph`);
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
 * The {@link WorkflowEngine} over `workflowStates`, its instants from `clock`. Each step holds the
 * run's lock and rebuilds its frontier from the outputs its state holds: no code is replayed, so
 * a task's code may change between steps as long as the graph does not, which the state's digest
 * of it checks. Ready tasks the workflow runs itself run one at a time, each attempt and output
 * written before the next starts. A task that throws ends its attempt `failed`, or `blocked` when
 * it threw `TaskBlocked`, ends the step so, and runs again on the next step. When only
 * handed-out tasks are ready, the step opens an attempt at each that has none open and answers
 * them. A reply must meet its task's JSON Schema, then its judge; a refused reply ends its attempt
 * `failed` and the task is handed out again under a new one. Every attempt records who started it
 * and when it started and ended, so a run's history is never lost.
 */
export function createWorkflowEngine({
  workflowStates,
  clock,
}: {
  readonly workflowStates: WorkflowStates;
  readonly clock: WorkflowRequirements['clock'];
}): WorkflowEngine {
  const ajv = new Ajv({ allErrors: true });
  const validators = new WeakMap<object, ValidateFunction>();
  const now = () => clock.now().toISOString();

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
        run: {
          runId: state.runId,
          workflow: definition.name,
          task,
          attempt: attemptsAt(state, task).at(-1)?.number ?? 1,
        },
      },
    };
  }

  /** The tasks ready in the run `state` holds, found without running any. */
  function readyTasks(topology: ReturnType<typeof topologyOf>, state: WorkflowState): string[] {
    const boundary = topology
      .createExternalWorkSession({
        acceptedCompletedWorkVertexIds: new Set(Object.keys(state.outputs)),
      })
      .runUntilWorkBoundary();
    return boundary.kind === 'awaitingSettlement'
      ? boundary.workSettlementTickets.map((ticket) => ticket.vertexId)
      : [];
  }

  /** `state` with a new attempt at task `id`, started now by the actor of `step`. */
  function beginAttempt(state: WorkflowState, id: string, step: Env): WorkflowState {
    return withAttempt(state, id, {
      number: attemptsAt(state, id).length + 1,
      startedAt: now(),
      actor: step.actor,
    });
  }

  /**
   * The tickets of the handed-out tasks among `ready`, each with its input from the run so far,
   * and the run with an attempt opened at each that had none open.
   */
  async function handOut<Sdk>(
    definition: WorkflowDefinition<Sdk>,
    puni: Sdk,
    step: Env,
    begun: WorkflowState,
    ready: readonly string[],
  ): Promise<{ readonly state: WorkflowState; readonly tickets: AgentTicket[] }> {
    let state = begun;
    const tickets: AgentTicket[] = [];
    for (const id of ready) {
      const task = own(definition.tasks, id);
      if (task === undefined || !isAgentTask(task)) continue;
      if (openAttempt(state, id) === undefined) state = beginAttempt(state, id, step);
      const input: unknown = Object.hasOwn(state.again, id)
        ? own(state.again, id)
        : await task.agent.input(contextOf(definition, puni, step, state, id));
      tickets.push({
        task: id,
        attempt: attemptsAt(state, id).at(-1)?.number ?? 1,
        performer: task.agent.performer ?? 'agent',
        ...(task.step === undefined ? {} : { step: task.step }),
        instructions: task.agent.instructions,
        input: asJson(input),
        replySchema: task.agent.reply.schema,
      });
    }
    return { state, tickets };
  }

  /**
   * `state` with the open attempt at task `id` ended as `cause` says, `blocked` when it is
   * `TaskBlocked` and `failed` otherwise, and the answer that says so.
   */
  function endInFailure(state: WorkflowState, id: string, cause: unknown, actor: Env['actor']) {
    const open = openAttempt(state, id);
    const reason = describeCause(cause);
    const outcome = isTaskBlocked(cause) ? 'blocked' : 'failed';
    const number = open?.number ?? attemptsAt(state, id).length;
    const next =
      open === undefined
        ? state
        : withAttempt(state, id, ended(open, actor, now(), outcome, reason));
    return {
      state: next,
      answer: answerFor(next, { status: outcome, task: id, attempt: number, reason }),
    };
  }

  /**
   * Runs every ready run task, then answers where the run stands. Unless `retryBlocked`, a run
   * task whose last attempt was blocked is left until a step that retries it, so a reply to
   * another task does not try it again.
   */
  async function advance<Sdk>(
    definition: WorkflowDefinition<Sdk>,
    puni: Sdk,
    step: Env,
    path: string,
    begun: WorkflowState,
    retryBlocked: boolean,
  ): Promise<WorkflowAnswer> {
    const topology = topologyOf(definition);
    let state = begun;
    for (;;) {
      const ready = readyTasks(topology, state);
      if (ready.length === 0) return answerFor(state, { status: 'done', outputs: state.outputs });
      let runnable: { readonly id: string; readonly task: WorkflowTask<Sdk> } | undefined;
      for (const id of ready) {
        const task = own(definition.tasks, id);
        const blocked = attemptsAt(state, id).at(-1)?.outcome === 'blocked';
        if (task !== undefined && !isAgentTask(task) && (retryBlocked || !blocked)) {
          runnable = { id, task };
          break;
        }
      }
      if (runnable === undefined || isAgentTask(runnable.task)) {
        const handed = await handOut(definition, puni, step, state, ready);
        workflowStates.write(path, handed.state);
        const blocked = ready.find((id) => attemptsAt(state, id).at(-1)?.outcome === 'blocked');
        const last = blocked === undefined ? undefined : attemptsAt(state, blocked).at(-1);
        if (handed.tickets.length === 0 && blocked !== undefined && last !== undefined) {
          return answerFor(handed.state, {
            status: 'blocked',
            task: blocked,
            attempt: last.number,
            reason: last.reason ?? 'blocked',
          });
        }
        return answerFor(handed.state, { status: 'needs_agent', tasks: handed.tickets });
      }
      const { id, task } = runnable;
      const stopped = openAttempt(state, id);
      if (stopped !== undefined) {
        state = withAttempt(
          state,
          id,
          ended(
            stopped,
            step.actor,
            now(),
            'failed',
            'the step running it stopped before it ended',
          ),
        );
      }
      state = beginAttempt(state, id, step);
      workflowStates.write(path, state);
      let output: unknown;
      try {
        output = asJson(await task.run(contextOf(definition, puni, step, state, id)));
      } catch (cause) {
        const failure = endInFailure(state, id, cause, step.actor);
        workflowStates.write(path, failure.state);
        return failure.answer;
      }
      const running = openAttempt(state, id);
      if (running !== undefined)
        state = withAttempt(state, id, ended(running, step.actor, now(), 'succeeded'));
      state = { ...state, outputs: { ...state.outputs, [id]: output } };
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
        `the workflow ${definition.name} changed its tasks, their needs or the steps they do since the run ${path} started; start a new run`,
      );
    }
    return state;
  }

  /** What task `id` of the run `state` holds reads as, as {@link TaskReading} says. */
  function readingOf(state: WorkflowState, id: string, ready: readonly string[]): TaskReading {
    if (Object.hasOwn(state.outputs, id)) return 'done';
    const last = attemptsAt(state, id).at(-1);
    if (last !== undefined && last.outcome === undefined) return 'in_progress';
    if (last?.outcome === 'blocked') return 'blocked';
    if (last?.outcome === 'failed') return 'failed';
    return ready.includes(id) ? 'ready' : 'waiting';
  }

  return {
    workflowOf: (env, statePath) =>
      workflowStates.read(resolve(workspaceOf(env), statePath)).workflow,
    report(definition, env, statePath): WorkflowRunReport {
      const path = resolve(workspaceOf(env), statePath);
      const state = readRun(definition, path);
      const ready = readyTasks(topologyOf(definition), state);
      return {
        runId: state.runId,
        workflow: state.workflow,
        definitionDigest: state.definitionDigest,
        ...(state.subject === undefined ? {} : { subject: state.subject }),
        startedAt: state.startedAt,
        startedBy: state.startedBy,
        tasks: describeWorkflow(definition).tasks.map(({ id, step }) => ({
          task: id,
          ...(step === undefined ? {} : { step }),
          reading: readingOf(state, id, ready),
          attempts: attemptsAt(state, id),
        })),
      };
    },
    async start(definition, puni, { inputs, env, state: statePath, subject }) {
      topologyOf(definition);
      judgeInputs(definition, inputs);
      judgeSubject(subject);
      const path = resolve(workspaceOf(env), statePath);
      const state: WorkflowState = {
        version: 2,
        runId: crypto.randomUUID(),
        workflow: definition.name,
        graph: digestGraph(definition),
        definitionDigest: describeWorkflow(definition).digest,
        ...(subject === undefined ? {} : { subject }),
        startedAt: now(),
        startedBy: env.actor,
        inputs,
        env,
        outputs: {},
        attempts: {},
        again: {},
      };
      workflowStates.create(path, state);
      return workflowStates.locked(path, () => advance(definition, puni, env, path, state, true));
    },
    async next(definition, puni, env, statePath) {
      const path = resolve(workspaceOf(env), statePath);
      return workflowStates.locked(path, () =>
        advance(definition, puni, env, path, readRun(definition, path), true),
      );
    },
    async submit(definition, puni, env, { state: statePath, task, attempt, reply }) {
      const path = resolve(workspaceOf(env), statePath);
      return workflowStates.locked(path, async () => {
        let state = readRun(definition, path);
        const declared = own(definition.tasks, task);
        if (declared === undefined || !isAgentTask(declared)) {
          refuseWorkflow(`the workflow ${definition.name} has no agent task ${task}`);
        }
        if (Object.hasOwn(state.outputs, task)) {
          refuseWorkflow(`the task ${task} of this run already has its reply`);
        }
        const topology = topologyOf(definition);
        const ready = readyTasks(topology, state);
        if (!ready.includes(task)) {
          refuseWorkflow(
            `the task ${task} is not waiting for a reply: a task it needs is not done`,
          );
        }
        if (openAttempt(state, task) === undefined) state = beginAttempt(state, task, env);
        const open = openAttempt(state, task);
        if (open === undefined) return refuseWorkflow(`the task ${task} has no open attempt`);
        if (attempt !== undefined && attempt !== open.number) {
          refuseWorkflow(
            `the reply is for attempt ${String(attempt)} of the task ${task}, but attempt ${String(open.number)} is open; it is stale`,
          );
        }
        const schemaProblem = judgeSchema(declared.agent.reply.schema, reply);
        const { judge } = declared.agent.reply;
        let judgement;
        try {
          judgement =
            schemaProblem !== undefined
              ? ({ kind: 'refused', reason: schemaProblem } as const)
              : judge === undefined
                ? ({ kind: 'accepted', value: reply } as const)
                : await judge(reply, contextOf(definition, puni, env, state, task));
        } catch (cause) {
          const failure = endInFailure(state, task, cause, env.actor);
          workflowStates.write(path, failure.state);
          return failure.answer;
        }
        if (judgement.kind === 'refused') {
          state = withAttempt(
            state,
            task,
            ended(open, env.actor, now(), 'failed', judgement.reason),
          );
          workflowStates.write(path, state);
          const handed = await handOut(definition, puni, env, state, ready);
          workflowStates.write(path, handed.state);
          return answerFor(handed.state, {
            status: 'needs_agent',
            tasks: handed.tickets,
            refused: { task, reason: judgement.reason },
          });
        }
        const again = Object.fromEntries(
          Object.entries(state.again).filter(([handedOut]) => handedOut !== task),
        );
        const next: WorkflowState =
          judgement.kind === 'again'
            ? {
                ...withAttempt(state, task, ended(open, env.actor, now(), 'continued')),
                again: { ...again, [task]: asJson(judgement.input) },
              }
            : {
                ...withAttempt(state, task, ended(open, env.actor, now(), 'succeeded')),
                again,
                outputs: { ...state.outputs, [task]: asJson(judgement.value) },
              };
        workflowStates.write(path, next);
        return advance(definition, puni, env, path, next, false);
      });
    },
  };
}
