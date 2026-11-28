import type { FileSystem } from '@puni-monorepo/shared-ports';
import type { Env } from '@puni-monorepo/shared-service';

/** A workflow input: what it is for, and whether a run may leave it out. */
export interface WorkflowInput {
  readonly description: string;
  readonly optional?: boolean | undefined;
}

/**
 * What a task sees: the `puni.*` SDK it calls, the run's inputs, the outputs of every task
 * accepted so far by task id, and the env to call the SDK with, its `run` naming this task and
 * attempt.
 */
export interface TaskContext<Sdk> {
  readonly puni: Sdk;
  readonly inputs: Readonly<Record<string, string>>;
  readonly outputs: Readonly<Record<string, unknown>>;
  readonly env: Env;
}

/** What an agent task's context holds: everything a {@link TaskContext} does but the SDK. */
export type AgentTaskContext = Omit<TaskContext<never>, 'puni'>;

/** How an agent's result is judged: accepted as its value, or refused with a reason. */
export type ResultJudgement =
  | { readonly accepted: true; readonly value: unknown }
  | { readonly accepted: false; readonly reason: string };

/**
 * A task the workflow runs itself: `run` calls the SDK and answers the task's output. It runs
 * again when its run is resumed before its output was accepted, so it must be safe to repeat.
 */
export interface RunTask<Sdk> {
  readonly needs?: readonly string[] | undefined;
  readonly run: (context: TaskContext<Sdk>) => Promise<unknown>;
}

/**
 * A task handed to an agent: the workflow pauses at it until an agent submits a result that
 * `reply.judge` accepts. `instructions` are the agent's whole prompt for the task, `input` the
 * data it works on, and `reply.schema` the JSON Schema the reply is asked to meet.
 */
export interface AgentTask {
  readonly needs?: readonly string[] | undefined;
  readonly agent: {
    readonly instructions: string;
    readonly input: (context: AgentTaskContext) => unknown;
    readonly reply: {
      readonly schema: Readonly<Record<string, unknown>>;
      readonly judge: (value: unknown) => ResultJudgement;
    };
  };
}

/** One task of a workflow. */
export type WorkflowTask<Sdk> = RunTask<Sdk> | AgentTask;

/**
 * A workflow: its name, what it does, its inputs by name, and its tasks by id, each needing the
 * tasks it names in `needs` first. The tasks form a graph without cycles; a task's outputs reach
 * the tasks after it through {@link TaskContext.outputs}.
 */
export interface WorkflowDefinition<Sdk> {
  readonly name: string;
  readonly description: string;
  readonly inputs: Readonly<Record<string, WorkflowInput>>;
  readonly tasks: Readonly<Record<string, WorkflowTask<Sdk>>>;
}

/**
 * A run of a workflow as its state file holds it: the workflow's name, the inputs, the env the
 * run started in (secret references only, never values), every accepted task's output by id,
 * and the attempts made at each task.
 */
export interface WorkflowState {
  readonly version: 1;
  readonly workflow: string;
  readonly inputs: Readonly<Record<string, string>>;
  readonly env: Env;
  readonly outputs: Readonly<Record<string, unknown>>;
  readonly attempts: Readonly<Record<string, number>>;
}

/** An agent task waiting for its result, as `needs_agent` hands it out. */
export interface AgentTicket {
  readonly task: string;
  readonly instructions: string;
  readonly input: unknown;
  readonly replySchema: Readonly<Record<string, unknown>>;
}

/**
 * Where a run stands after a step: `done`, every task's output by id; or `needs_agent`, the agent
 * tasks now ready, with `refused` naming a submitted result that was not accepted and why.
 */
export type WorkflowAnswer =
  | { readonly status: 'done'; readonly outputs: Readonly<Record<string, unknown>> }
  | {
      readonly status: 'needs_agent';
      readonly tasks: readonly AgentTicket[];
      readonly refused?: { readonly task: string; readonly reason: string } | undefined;
    };

/** The state files of runs, by absolute path. */
export interface WorkflowStates {
  /** Writes the state of a new run; a file already at `path` is refused. */
  create(path: string, state: WorkflowState): void;
  /** Reads the state at `path`. */
  read(path: string): WorkflowState;
  /** Replaces the state at `path`. */
  write(path: string, state: WorkflowState): void;
}

/** How a run is started: its inputs, the env it runs in, and where its state file goes. */
export interface WorkflowStart {
  readonly inputs: Readonly<Record<string, string>>;
  readonly env: Env;
  readonly state: string;
}

/**
 * Runs workflows over an SDK: starts a run, continues one from its state file, and takes an
 * agent's reply for one of its tasks. Each answers where the run then stands. A relative state
 * path is read from the env's workspace root.
 */
export interface WorkflowEngine {
  start<Sdk>(
    definition: WorkflowDefinition<Sdk>,
    puni: Sdk,
    start: WorkflowStart,
  ): Promise<WorkflowAnswer>;
  next<Sdk>(
    definition: WorkflowDefinition<Sdk>,
    puni: Sdk,
    env: Env,
    state: string,
  ): Promise<WorkflowAnswer>;
  submit<Sdk>(
    definition: WorkflowDefinition<Sdk>,
    puni: Sdk,
    env: Env,
    submission: WorkflowSubmission,
  ): Promise<WorkflowAnswer>;
  /** The name of the workflow whose run the state at `state` holds. */
  workflowOf(env: Env, state: string): string;
}

/** An agent's reply to one task of a run. */
export interface WorkflowSubmission {
  readonly state: string;
  readonly task: string;
  readonly reply: unknown;
}

/**
 * A workflow bound to the engine and the SDK it runs over: its name, description and inputs, and
 * the three steps of a run without the definition or the SDK to pass.
 */
export interface CatalogedWorkflow {
  readonly name: string;
  readonly description: string;
  readonly inputs: Readonly<Record<string, WorkflowInput>>;
  start(start: WorkflowStart): Promise<WorkflowAnswer>;
  next(env: Env, state: string): Promise<WorkflowAnswer>;
  submit(env: Env, submission: WorkflowSubmission): Promise<WorkflowAnswer>;
}

/** The workflows a host can run, in the order it lists them. */
export interface WorkflowCatalog {
  list(): readonly CatalogedWorkflow[];
}

/** What the workflow module needs from its host. */
export interface WorkflowRequirements {
  readonly fileSystem: FileSystem;
}

/** What the workflow module exports. */
export interface WorkflowExports {
  readonly workflowEngine: WorkflowEngine;
}
