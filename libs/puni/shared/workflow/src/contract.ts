import type { FileSystem } from '@puni-monorepo/shared-ports';

export type { WorkflowModules } from '@puni-monorepo/shared-ports';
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

/**
 * What a judge makes of an agent's reply: `accepted`, the task's output being `value`; `refused`,
 * the task still waiting, with the reason the agent is shown; or `again`, the reply taken as one
 * step and the task handed out once more with `input`, as a loop of agent steps is.
 */
export type ReplyJudgement =
  | { readonly kind: 'accepted'; readonly value: unknown }
  | { readonly kind: 'refused'; readonly reason: string }
  | { readonly kind: 'again'; readonly input: unknown };

/**
 * A task the workflow runs itself: `run` calls the SDK and answers the task's output, which must
 * be JSON. It runs again when its run is resumed before its output was accepted, so it must be
 * safe to repeat.
 */
export interface RunTask<Sdk> {
  readonly needs?: readonly string[] | undefined;
  readonly run: (context: TaskContext<Sdk>) => Promise<unknown>;
}

/**
 * A task handed to an agent: the workflow pauses at it until a reply is accepted. `instructions`
 * are the agent's whole prompt for the task and `input` the data it works on. A reply must meet
 * the JSON Schema `reply.schema`; one that does is then judged by `reply.judge`, which may call
 * the SDK, and is accepted as it is when there is no judge.
 */
export interface AgentTask<Sdk> {
  readonly needs?: readonly string[] | undefined;
  readonly agent: {
    readonly instructions: string;
    readonly input: (context: TaskContext<Sdk>) => unknown;
    readonly reply: {
      readonly schema: Readonly<Record<string, unknown>>;
      readonly judge?: (reply: unknown, context: TaskContext<Sdk>) => Promise<ReplyJudgement>;
    };
  };
}

/** One task of a workflow. */
export type WorkflowTask<Sdk> = RunTask<Sdk> | AgentTask<Sdk>;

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

/** A task that failed: the attempt, and what failed, as the run's answer and its state say. */
export interface TaskFailure {
  readonly attempt: number;
  readonly reason: string;
}

/**
 * A run of a workflow as its state file holds it: the workflow's name and the digest of the graph
 * the run started on, the inputs, the env the run started in (secret references only, never
 * values), every accepted task's output by id, the attempts made at each task, the input an agent
 * task is handed out again with, and the last failure of each task still to run.
 */
export interface WorkflowState {
  readonly version: 1;
  readonly workflow: string;
  readonly graph: string;
  readonly inputs: Readonly<Record<string, string>>;
  readonly env: Env;
  readonly outputs: Readonly<Record<string, unknown>>;
  readonly attempts: Readonly<Record<string, number>>;
  readonly again: Readonly<Record<string, unknown>>;
  readonly failures: Readonly<Record<string, TaskFailure>>;
}

/** An agent task waiting for its reply, as `needs_agent` hands it out. */
export interface AgentTicket {
  readonly task: string;
  readonly instructions: string;
  readonly input: unknown;
  readonly replySchema: Readonly<Record<string, unknown>>;
}

/**
 * Where a run stands after a step: `done`, every task's output by id; `needs_agent`, the agent
 * tasks now ready, with `refused` naming a submitted reply that was not accepted and why; or
 * `failed`, the task that threw, its attempt and why, the next step running it again.
 */
export type WorkflowAnswer =
  | { readonly status: 'done'; readonly outputs: Readonly<Record<string, unknown>> }
  | {
      readonly status: 'needs_agent';
      readonly tasks: readonly AgentTicket[];
      readonly refused?: { readonly task: string; readonly reason: string } | undefined;
    }
  | ({ readonly status: 'failed'; readonly task: string } & TaskFailure);

/** The state files of runs, by absolute path. */
export interface WorkflowStates {
  /** Writes the state of a new run; a file already at `path` is refused. */
  create(path: string, state: WorkflowState): void;
  /** Reads the state at `path`. */
  read(path: string): WorkflowState;
  /** Replaces the state at `path`, whole. */
  write(path: string, state: WorkflowState): void;
  /**
   * Runs `step` holding the run's lock, a file beside its state, so two steps of one run never
   * interleave; a lock already held is refused naming its file.
   */
  locked<Value>(path: string, step: () => Promise<Value>): Promise<Value>;
}

/** How a run is started: its inputs, the env it runs in, and where its state file goes. */
export interface WorkflowStart {
  readonly inputs: Readonly<Record<string, string>>;
  readonly env: Env;
  readonly state: string;
}

/** An agent's reply to one task of a run. */
export interface WorkflowSubmission {
  readonly state: string;
  readonly task: string;
  readonly reply: unknown;
}

/**
 * Runs workflows over an SDK: starts a run, continues one from its state file, and takes an
 * agent's reply for one of its tasks. Each answers where the run then stands. A relative state
 * path is read from the env's workspace root, which must be absolute.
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

/**
 * The workflows a host can run for a call in `env`, in the order it lists them, each name once:
 * those it ships, and those the governed repository of the env's workspace declares.
 */
export interface WorkflowCatalog {
  list(env: Env): Promise<readonly CatalogedWorkflow[]>;
}

/** What the workflow module needs from its host. */
export interface WorkflowRequirements {
  readonly fileSystem: FileSystem;
}

/** What the workflow module exports. */
export interface WorkflowExports {
  readonly workflowEngine: WorkflowEngine;
}
