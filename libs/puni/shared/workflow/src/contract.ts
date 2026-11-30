import type {
  Clock,
  FileSystem,
  RunStores,
  WbsCommand,
  WbsStep,
} from '@puni-monorepo/shared-ports';
import type { GraphWorkflow } from './graph-description';

export type {
  FileSystem,
  RunStores,
  WbsCommand,
  WbsPlans,
  WbsServer,
  WbsStep,
  WorkflowModules,
} from '@puni-monorepo/shared-ports';
import type { Actor, Env } from '@puni-monorepo/shared-service';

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
 * The step of a work breakdown structure a task does, as the platform's step catalogue names it:
 * its `code`, a lower-case letter then lower-case letters, digits or hyphens, never `s<digits>`
 * or `s<digits>-…`, which the platform keeps for ordinal references; and the `title` people read.
 * A task without one is the workflow's own plumbing, which no work item shows.
 */
export interface TaskStep {
  readonly code: string;
  readonly title: string;
}

/**
 * A task the workflow runs itself: `run` calls the SDK and answers the task's output, which must
 * be JSON. It runs again when its run is resumed before its output was accepted, so it must be
 * safe to repeat. A task that cannot go on until someone outside the run acts, such as a check
 * with findings, throws through `blockTask` of `failures.ts` rather than failing.
 */
export interface RunTask<Sdk> {
  readonly needs?: readonly string[] | undefined;
  readonly step?: TaskStep | undefined;
  readonly run: (context: TaskContext<Sdk>) => Promise<unknown>;
}

/** Who does an agent task's work when it is handed out: an agent, or a person. */
export type TaskPerformer = 'agent' | 'person';

/**
 * A task handed out of the run: the workflow pauses at it until a reply is accepted.
 * `performer` says who does it, an agent unless it says a person. `instructions` are the
 * performer's whole prompt for the task and `input` the data it works on. A reply must meet the
 * JSON Schema `reply.schema`; one that does is then judged by `reply.judge`, which may call the
 * SDK, and is accepted as it is when there is no judge.
 */
export interface AgentTask<Sdk> {
  readonly needs?: readonly string[] | undefined;
  readonly step?: TaskStep | undefined;
  readonly agent: {
    readonly performer?: TaskPerformer | undefined;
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

/** A task that failed or was blocked: the attempt, and why, as the run's answer says. */
export interface TaskFailure {
  readonly attempt: number;
  readonly reason: string;
}

/**
 * What a run is about in the platform's work breakdown structure: the project, at the revision
 * whose steps the run was started against; the work package of that project holding the work
 * item; and the leaf work item whose steps its tasks do.
 */
export interface RunSubject {
  readonly projectId: string;
  readonly projectRevision: number;
  readonly workPackageId: string;
  readonly workItemId: string;
}

/**
 * How an attempt ended: `succeeded`, its output accepted; `continued`, a reply taken as one round
 * of a task handed out again; `failed`, it threw or its reply was refused; `blocked`, it stopped
 * at an impediment someone outside the run must clear. Absent while the attempt runs.
 */
export type AttemptOutcome = 'succeeded' | 'continued' | 'failed' | 'blocked';

/**
 * One attempt at a task, never pruned: its number counted from 1, the instants it started and
 * ended (ISO 8601), how it ended, who started it, who ended it, and why it failed or was blocked.
 * A run task's attempt starts when it runs; a handed-out task's when it is first handed out, and
 * it ends with a reply, `endedBy` the reply's submitter.
 */
export interface TaskAttempt {
  readonly number: number;
  readonly startedAt: string;
  readonly endedAt?: string | undefined;
  readonly outcome?: AttemptOutcome | undefined;
  readonly actor: Actor;
  readonly endedBy?: Actor | undefined;
  readonly reason?: string | undefined;
}

/**
 * What a run has posted to the WBS of one task: how many of its attempts' starts and ends, whether
 * it last posted the step node blocked, and whether it marked the node done.
 */
export interface WbsSyncMark {
  readonly started: number;
  readonly ended: number;
  readonly blocked: boolean;
  readonly done: boolean;
}

/**
 * A run of a workflow as its state file holds it: its `runId`, minted when it starts; the
 * workflow's name, the digest of the graph the run started on and the {@link
 * WorkflowDescription.digest} of the definition; the {@link RunSubject} when it has one; when
 * and by whom it started; the inputs; the env the run started in (secret references only, never
 * values); every accepted task's output by id; every attempt at each task; and the input a task
 * is handed out again with; and, once it has synced to the WBS, what it posted there by task.
 */
export interface WorkflowState {
  readonly version: 2;
  readonly runId: string;
  readonly workflow: string;
  readonly graph: string;
  readonly definitionDigest: string;
  readonly subject?: RunSubject | undefined;
  readonly startedAt: string;
  readonly startedBy: Actor;
  readonly inputs: Readonly<Record<string, string>>;
  readonly env: Env;
  readonly outputs: Readonly<Record<string, unknown>>;
  readonly attempts: Readonly<Record<string, readonly TaskAttempt[]>>;
  readonly again: Readonly<Record<string, unknown>>;
  readonly wbsSync?: Readonly<Record<string, WbsSyncMark>> | undefined;
}

/**
 * The work package a run's subject names, on one WBS server: its steps, and applying a batch of
 * plan commands to it, whole or not at all.
 */
export interface WbsTarget {
  readSteps(workPackageId: string): Promise<readonly WbsStep[]>;
  applyCommands(workPackageId: string, commands: readonly WbsCommand[]): Promise<void>;
}

/**
 * What a sync posted: the run, the work package and work item of its subject, and the commands
 * it applied as one batch, none when the WBS already had everything.
 */
export interface WbsSyncReport {
  readonly runId: string;
  readonly workPackageId: string;
  readonly workItemId: string;
  readonly commands: readonly WbsCommand[];
}

/**
 * A handed-out task waiting for its reply, as `needs_agent` hands it out: the task, the attempt
 * a reply answers, who performs it, the step it does when it does one, and its instructions,
 * input and reply schema.
 */
export interface AgentTicket {
  readonly task: string;
  readonly attempt: number;
  readonly performer: TaskPerformer;
  readonly step?: TaskStep | undefined;
  readonly instructions: string;
  readonly input: unknown;
  readonly replySchema: Readonly<Record<string, unknown>>;
}

/**
 * Where a run stands after a step, with the run's id: `done`, every task's output by id;
 * `needs_agent`, the handed-out tasks now ready, with `refused` naming a submitted reply that was
 * not accepted and why; `failed`, the task that threw, its attempt and why, the next step running
 * it again; or `blocked`, the task that stopped at an impediment, its attempt and why, the next
 * step trying it again once the impediment is cleared.
 */
export type WorkflowAnswer = { readonly runId: string } & (
  | { readonly status: 'done'; readonly outputs: Readonly<Record<string, unknown>> }
  | {
      readonly status: 'needs_agent';
      readonly tasks: readonly AgentTicket[];
      readonly refused?: { readonly task: string; readonly reason: string } | undefined;
    }
  | ({ readonly status: 'failed'; readonly task: string } & TaskFailure)
  | ({ readonly status: 'blocked'; readonly task: string } & TaskFailure)
);

/**
 * What a task of a run reads as, derived from the run on every read and never stored: `done`, its
 * output accepted; `in_progress`, an attempt open; `blocked` or `failed`, as its last attempt
 * ended; `ready`, every task it needs done; otherwise `waiting`, a task it needs not done. The
 * platform's node reading `waiting` is this `ready`.
 */
export type TaskReading = 'waiting' | 'ready' | 'in_progress' | 'blocked' | 'failed' | 'done';

/** One task of a run as {@link WorkflowRunReport} reports it. */
export interface TaskReport {
  readonly task: string;
  readonly step?: TaskStep | undefined;
  readonly reading: TaskReading;
  readonly attempts: readonly TaskAttempt[];
}

/**
 * A run as a work breakdown structure reads it, without changing it: its id, workflow and
 * definition digest, its subject, when and by whom it started, and each task in the order of
 * {@link WorkflowDescription.tasks}, with what it reads as and every attempt at it.
 */
export interface WorkflowRunReport {
  readonly runId: string;
  readonly workflow: string;
  readonly definitionDigest: string;
  readonly subject?: RunSubject | undefined;
  readonly startedAt: string;
  readonly startedBy: Actor;
  readonly tasks: readonly TaskReport[];
}

/**
 * One task of a workflow as {@link WorkflowDescription} describes it: its id, whether the
 * workflow runs it or hands it out and to whom, the tasks it needs, its step, and, for a
 * handed-out task, the SHA-256 of its instructions and its reply schema.
 */
export interface DescribedTask {
  readonly id: string;
  readonly kind: 'run' | 'agent' | 'subgraph';
  readonly performer?: TaskPerformer | undefined;
  readonly needs: readonly string[];
  readonly step?: TaskStep | undefined;
  readonly instructionsSha256?: string | undefined;
  readonly replySchema?: Readonly<Record<string, unknown>> | undefined;
}

/**
 * One step of a workflow as a work breakdown structure takes it: its code and title, the task
 * that does it, and the codes of the steps it comes after: the steps among the tasks it needs,
 * directly or through tasks that do no step, less any that another of them comes after.
 */
export interface DescribedStep {
  readonly code: string;
  readonly title: string;
  readonly task: string;
  readonly after: readonly string[];
}

/**
 * A workflow as data, read without running any task: its name, description and inputs, its tasks
 * in an order where each comes after those it needs (ties by id), its steps in the same order,
 * and `digest`, the SHA-256 of all of it but the digest, which changes with any task, need,
 * step, instruction or schema.
 */
export interface WorkflowDescription {
  readonly name: string;
  readonly description: string;
  readonly inputs: Readonly<Record<string, WorkflowInput>>;
  readonly tasks: readonly DescribedTask[];
  readonly steps: readonly DescribedStep[];
  readonly routes?: readonly DescribedRoute[] | undefined;
  readonly digest: string;
}

/**
 * One way a workflow on LangGraph goes from one task to another: `from` and `to` are task ids,
 * LangGraph's `__start__` or `__end__`; `conditional` when a branch or a task's own `Command`
 * chooses it, rather than a static edge or a join.
 */
export interface DescribedRoute {
  readonly from: string;
  readonly to: string;
  readonly conditional: boolean;
}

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

/**
 * How a run is started: its inputs, the env it runs in, where its state file goes, and the
 * {@link RunSubject} it does the steps of, when it does a work item's.
 */
export interface WorkflowStart {
  readonly inputs: Readonly<Record<string, string>>;
  readonly env: Env;
  readonly state: string;
  readonly subject?: RunSubject | undefined;
}

/**
 * A reply to one handed-out task of a run. With `attempt`, a reply to any other attempt than the
 * one now open is refused as stale.
 */
export interface WorkflowSubmission {
  readonly state: string;
  readonly task: string;
  readonly attempt?: number | undefined;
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
  /** The run the state at `state` holds, as a work breakdown structure reads it; it changes nothing. */
  report<Sdk>(definition: WorkflowDefinition<Sdk>, env: Env, state: string): WorkflowRunReport;
  /**
   * Posts to `target` what the run at `state` has done on its subject's step nodes since its last
   * sync, as `planWbsSync` of `wbs-sync.ts` plans it, then records what it posted, so a repeat posts nothing
   * twice. A run without a subject, or a step code the work package does not have, is refused;
   * a WBS that cannot be read or refuses the batch is `WbsSyncFailed`, nothing recorded.
   */
  syncToWbs<Sdk>(
    definition: WorkflowDefinition<Sdk>,
    env: Env,
    state: string,
    target: WbsTarget,
  ): Promise<WbsSyncReport>;
  /** The name of the workflow whose run the state at `state` holds. */
  workflowOf(env: Env, state: string): string;
}

/**
 * A workflow bound to the engine and the SDK it runs over: its name, description and inputs, the
 * three steps of a run and its report without the definition or the SDK to pass, and the
 * workflow as data.
 */
export interface CatalogedWorkflow {
  readonly name: string;
  readonly description: string;
  readonly inputs: Readonly<Record<string, WorkflowInput>>;
  start(start: WorkflowStart): Promise<WorkflowAnswer>;
  next(env: Env, state: string): Promise<WorkflowAnswer>;
  submit(env: Env, submission: WorkflowSubmission): Promise<WorkflowAnswer>;
  report(env: Env, state: string): Promise<WorkflowRunReport>;
  syncToWbs(env: Env, state: string, target: WbsTarget): Promise<WbsSyncReport>;
  describe(): WorkflowDescription;
}

/**
 * The workflows a host can run for a call in `env`, in the order it lists them, each name once:
 * those it ships, and those the governed repository of the env's workspace declares.
 */
export interface WorkflowCatalog {
  list(env: Env): Promise<readonly CatalogedWorkflow[]>;
}

/** What the workflow module needs from its host: its file system, and its clock for attempts. */
export interface WorkflowRequirements {
  readonly fileSystem: FileSystem;
  readonly clock: Clock;
}

/** What the workflow module exports. */
export interface WorkflowExports {
  readonly workflowEngine: WorkflowEngine;
}

/**
 * A run of a workflow on LangGraph as puni records it beside LangGraph's checkpoints, which hold
 * the run's state: its id, which is LangGraph's thread id; the workflow's name and the
 * WorkflowDescription digest the run is pinned to; the subject; when and by whom it started; the
 * inputs; the env it started in; every attempt at each task, by task id; the tasks paused at a
 * hand-out, whose attempts stay open; and what it has posted to the WBS.
 */
export interface GraphRunRecord {
  readonly version: 3;
  readonly runId: string;
  readonly workflow: string;
  readonly definitionDigest: string;
  readonly subject?: RunSubject | undefined;
  readonly startedAt: string;
  readonly startedBy: Actor;
  readonly inputs: Readonly<Record<string, string>>;
  readonly env: Env;
  readonly attempts: Readonly<Record<string, readonly TaskAttempt[]>>;
  readonly paused: readonly string[];
  readonly wbsSync?: Readonly<Record<string, WbsSyncMark>> | undefined;
}

/**
 * Runs workflows on LangGraph over the SDK they call, as {@link WorkflowEngine} runs the older
 * ones: each call names the run by its store, `state`, a SQLite file relative to the env's
 * workspace root, which keeps one run.
 */
export interface GraphWorkflowEngine {
  start<Sdk>(workflow: GraphWorkflow<Sdk>, sdk: Sdk, start: WorkflowStart): Promise<WorkflowAnswer>;
  next<Sdk>(
    workflow: GraphWorkflow<Sdk>,
    sdk: Sdk,
    env: Env,
    state: string,
  ): Promise<WorkflowAnswer>;
  submit<Sdk>(
    workflow: GraphWorkflow<Sdk>,
    sdk: Sdk,
    env: Env,
    submission: WorkflowSubmission,
  ): Promise<WorkflowAnswer>;
  report<Sdk>(
    workflow: GraphWorkflow<Sdk>,
    sdk: Sdk,
    env: Env,
    state: string,
  ): Promise<WorkflowRunReport>;
  syncToWbs<Sdk>(
    workflow: GraphWorkflow<Sdk>,
    sdk: Sdk,
    env: Env,
    state: string,
    target: WbsTarget,
  ): Promise<WbsSyncReport>;
  /** The name of the workflow whose run the store at `state` keeps. */
  workflowOf(env: Env, state: string): Promise<string>;
}

/** What the LangGraph engine needs from its host: where runs are kept, and its clock. */
export interface GraphEngineRequirements {
  readonly runStores: RunStores;
  readonly clock: Clock;
}
