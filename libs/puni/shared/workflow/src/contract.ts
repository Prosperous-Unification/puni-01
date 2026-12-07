import type {
  PuniAgentAdapterEntry,
  PuniRoundImpediment,
  PuniProfileChoice,
  PuniAmbientEnvironment,
  PuniClock,
  PuniHostConfiguration,
  PuniPerformedRoundLog,
  PuniProcessStopper,
  PuniRoundSlots,
  PuniRunSandboxes,
  PuniSandboxKind,
  PuniSecretProvider,
  PuniTaskPin,
  PuniTimers,
  PuniFileSystem,
  PuniRunStores,
  PuniTraceSender,
  PuniWbsCommand,
  PuniWbsStep,
} from '@puni-monorepo/shared-ports';
import type { PuniRepositoryRegistryResource } from '@puni-monorepo/shared-checkout';

import type { PuniGraphWorkflow } from './graph-description';

export type {
  PuniAgentAdapter,
  PuniAgentAdapterEntry,
  PuniAgentName,
  PuniAgentPermissions,
  PuniAgentProfile,
  PuniAdapterRoundRequest,
  PuniAgentSpec,
  PuniCloudName,
  PuniAgentContinuation,
  PuniAgentConversation,
  PuniConversationId,
  PuniCredentialSource,
  PuniEffortId,
  PuniAgentEndpoint,
  PuniExecutionKey,
  PuniRoundImpediment,
  PuniJsonSchema,
  PuniLoginName,
  PuniModelChoice,
  PuniModelId,
  PuniObservedLogin,
  PuniPermissionSetting,
  PuniAgentPermissionName,
  PuniProfileChoice,
  PuniProfileHint,
  PuniProfileName,
  PuniConfigReading,
  PuniRoundAsk,
  PuniRoundLimits,
  PuniAdapterRoundOutcome,
  PuniRoundProgress,
  PuniRoundReceipt,
  PuniRoundTelemetry,
  PuniSecretUse,
  PuniSessionAttributes,
  PuniSessionHandle,
  PuniStrategyName,
  PuniTaskPin,
  PuniToolPermissions,
  PuniClock,
  PuniFileSystem,
  PuniOpenedPullRequest,
  PuniPerformedRoundLog,
  PuniProcessStopper,
  PuniPushedRef,
  PuniRemoteTips,
  PuniRoundSlots,
  PuniRunSandbox,
  PuniRunSandboxes,
  PuniSandboxKind,
  PuniJournalledRoundTry,
  PuniRoundJournal,
  PuniRunRecords,
  PuniRunStore,
  PuniRunStores,
  PuniTimers,
  PuniTraceSender,
  PuniWbsCommand,
  PuniWbsPlans,
  PuniWbsServer,
  PuniWbsStep,
  PuniWorkflowModules,
} from '@puni-monorepo/shared-ports';
import type { PuniServiceCallActor, PuniServiceCallEnv } from '@puni-monorepo/shared-service';

/** A workflow input: what it is for, and whether a run may leave it out. */
export interface PuniWorkflowInputDeclaration {
  readonly description: string;
  readonly optional?: boolean | undefined;
}

/**
 * The step of a work breakdown structure a task does, as the platform's step catalogue names it:
 * its `code`, a lower-case letter then lower-case letters, digits or hyphens, never `s<digits>`
 * or `s<digits>-…`, which the platform keeps for ordinal references; and the `title` people read.
 * A task without one is the workflow's own plumbing, which no work item shows.
 */
export interface PuniTaskWbsStep {
  readonly code: string;
  readonly title: string;
}

/** Who does an agent task's work when it is handed out: an agent, or a person. */
export type PuniTaskPerformer = 'agent' | 'person';

/** A task that failed or was blocked: the attempt, and why, as the run's answer says. */
export interface PuniTaskFailure {
  readonly attempt: number;
  readonly reason: string;
}

/**
 * What a run is about in the platform's work breakdown structure: the project, at the revision
 * whose steps the run was started against; the work package of that project holding the work
 * item; and the leaf work item whose steps its tasks do.
 */
export interface PuniRunSubject {
  readonly projectId: string;
  readonly projectRevision: number;
  readonly workPackageId: string;
  readonly workItemId: string;
}

/**
 * How an attempt ended: `succeeded`, its output accepted; `continued`, a reply taken as one round
 * of a task handed out again; `failed`, it threw or its reply was refused; `blocked`, it stopped
 * at an impediment someone outside the run must clear; `timed_out`, its performed round ran out of
 * time, which the next step tries again; `cancelled`, its run was cancelled while it was open.
 * Absent while the attempt runs.
 */
export type PuniAttemptOutcome =
  'succeeded' | 'continued' | 'failed' | 'blocked' | 'timed_out' | 'cancelled';

/**
 * One attempt at a task, never pruned: its number counted from 1, the instants it started and
 * ended (ISO 8601), how it ended, who started it, who ended it, and why it failed or was blocked.
 * A run task's attempt starts when it runs; a handed-out task's when it is first handed out, and
 * it ends with a reply, `endedBy` the reply's submitter. A performed attempt names its round in
 * the run's round journal, where who performed it with which profile, login and model is kept; a
 * blocked one names its impediment when one stopped it.
 */
export interface PuniTaskAttempt {
  readonly number: number;
  readonly startedAt: string;
  readonly endedAt?: string | undefined;
  readonly outcome?: PuniAttemptOutcome | undefined;
  readonly actor: PuniServiceCallActor;
  readonly endedBy?: PuniServiceCallActor | undefined;
  readonly reason?: string | undefined;
  readonly round?: PuniRoundTryPointer | undefined;
  readonly impediment?: PuniRoundImpediment | undefined;
}

/** A try at a round in a run's round journal: the round's execution key and the try's number. */
export interface PuniRoundTryPointer {
  readonly executionKey: string;
  readonly tryNumber: number;
}

/** A task stopped at an impediment while the run went on: its attempt, why, and what stops it. */
export interface PuniBlockedTask {
  readonly task: string;
  readonly attempt: number;
  readonly reason: string;
  readonly impediment: PuniRoundImpediment;
}

/**
 * What a run has posted to the WBS of one task: how many of its attempts' starts and ends, whether
 * it last posted the step node blocked, and whether it marked the node done.
 */
export interface PuniWbsSyncMark {
  readonly started: number;
  readonly ended: number;
  readonly blocked: boolean;
  readonly done: boolean;
}

/**
 * The work package a run's subject names, on one WBS server: its steps, and applying a batch of
 * plan commands to it, whole or not at all.
 */
export interface PuniWbsTarget {
  readSteps(workPackageId: string): Promise<readonly PuniWbsStep[]>;
  applyCommands(workPackageId: string, commands: readonly PuniWbsCommand[]): Promise<void>;
}

/**
 * What a sync posted: the run, the work package and work item of its subject, and the commands
 * it applied as one batch, none when the WBS already had everything.
 */
export interface PuniWbsSyncReport {
  readonly runId: string;
  readonly workPackageId: string;
  readonly workItemId: string;
  readonly commands: readonly PuniWbsCommand[];
}

/**
 * A handed-out task waiting for its reply, as `needs_agent` hands it out: the task, the attempt
 * a reply answers, the id of the pause it waits at, which a reply names to answer this hand-out
 * and no later one, who performs it, the step it does when it does one, its instructions, input
 * and reply schema, why its last reply was refused, and the directory the run works in when it
 * works in one of its own.
 */
export interface PuniAgentTicket {
  readonly task: string;
  readonly attempt: number;
  readonly pause?: string | undefined;
  readonly performer: PuniTaskPerformer;
  readonly step?: PuniTaskWbsStep | undefined;
  readonly instructions: string;
  readonly input: unknown;
  readonly replySchema: Readonly<Record<string, unknown>>;
  readonly refusal?: string | undefined;
  readonly workspace?: string | undefined;
}

/**
 * Where a run stands after a step, with the run's id: `done`, every task's output by id;
 * `needs_agent`, the handed-out tasks now ready, with `refused` naming a submitted reply that was
 * not accepted and why; `failed`, the task that threw, its attempt and why, the next step running
 * it again; or `blocked`, the task that stopped at an impediment, its attempt and why, the next
 * step trying it again once the impediment is cleared. A `failed` or `blocked` answer also gives
 * the tickets ready and the tasks blocked beside it in the same step, which a reply may answer
 * before the failure is dealt with.
 */
export type PuniWorkflowAnswer = { readonly runId: string } & (
  | { readonly status: 'done'; readonly outputs: Readonly<Record<string, unknown>> }
  | {
      readonly status: 'needs_agent';
      readonly tasks: readonly PuniAgentTicket[];
      readonly refused?: { readonly task: string; readonly reason: string } | undefined;
      readonly blocked?: readonly PuniBlockedTask[] | undefined;
    }
  | ({
      readonly status: 'failed';
      readonly task: string;
      readonly tasks?: readonly PuniAgentTicket[] | undefined;
      readonly blocked?: readonly PuniBlockedTask[] | undefined;
    } & PuniTaskFailure)
  | ({
      readonly status: 'blocked';
      readonly task: string;
      readonly impediment?: PuniRoundImpediment | undefined;
      readonly tasks?: readonly PuniAgentTicket[] | undefined;
      readonly blocked?: readonly PuniBlockedTask[] | undefined;
    } & PuniTaskFailure)
);

/**
 * What a task of a run reads as, derived from the run on every read and never stored: `done`, its
 * output accepted; `in_progress`, an attempt open; `blocked` or `failed`, as its last attempt
 * ended, a `timed_out` one reading `failed`; `cancelled`, not done when its run was cancelled;
 * `ready`, every task it needs done; otherwise `waiting`, a task it needs not done. The platform's
 * node reading `waiting` is this `ready`.
 */
export type PuniTaskStatus =
  'waiting' | 'ready' | 'in_progress' | 'blocked' | 'failed' | 'cancelled' | 'done';

/** One task of a run as {@link PuniWorkflowRunReport} reports it. */
export interface PuniTaskReport {
  readonly task: string;
  readonly step?: PuniTaskWbsStep | undefined;
  readonly reading: PuniTaskStatus;
  readonly attempts: readonly PuniTaskAttempt[];
}

/**
 * A run as a work breakdown structure reads it, without changing it: its id, workflow and
 * definition digest, its subject, when and by whom it started, how it ended if it was cancelled,
 * and each task in the order of {@link PuniWorkflowDescription.tasks}, with what it reads as and every
 * attempt at it.
 */
export interface PuniWorkflowRunReport {
  readonly runId: string;
  readonly workflow: string;
  readonly definitionDigest: string;
  readonly subject?: PuniRunSubject | undefined;
  readonly startedAt: string;
  readonly startedBy: PuniServiceCallActor;
  readonly ended?: PuniRunEnd | undefined;
  readonly tasks: readonly PuniTaskReport[];
}

/**
 * One task of a workflow as {@link PuniWorkflowDescription} describes it: its id, whether the
 * workflow runs it or hands it out and to whom, the tasks it needs, its step; for a handed-out
 * task, the SHA-256 of its instructions, its reply schema, its pin and its profile hint; and for a
 * subgraph, what is inside it.
 */
export interface PuniDescribedTask {
  readonly id: string;
  readonly kind: 'run' | 'agent' | 'subgraph';
  readonly performer?: PuniTaskPerformer | undefined;
  readonly needs: readonly string[];
  readonly step?: PuniTaskWbsStep | undefined;
  readonly instructionsSha256?: string | undefined;
  readonly replySchema?: Readonly<Record<string, unknown>> | undefined;
  readonly pin?: PuniTaskPin | undefined;
  readonly profileHint?: string | undefined;
  readonly inside?: PuniDescribedSubgraph | undefined;
}

/** A join: the task `to` runs once, when every task of `from` is done. */
export interface PuniDescribedJoin {
  readonly from: readonly string[];
  readonly to: string;
}

/** The tasks of a subgraph, every way between them, and its joins, when it has any. */
export interface PuniDescribedSubgraph {
  readonly tasks: readonly PuniDescribedTask[];
  readonly routes: readonly PuniDescribedRoute[];
  readonly joins?: readonly PuniDescribedJoin[] | undefined;
}

/**
 * One step of a workflow as a work breakdown structure takes it: its code and title, the task
 * that does it, and the codes of the steps it comes after: the steps among the tasks it needs,
 * directly or through tasks that do no step, less any that another of them comes after.
 */
export interface PuniDescribedWbsStep {
  readonly code: string;
  readonly title: string;
  readonly task: string;
  readonly after: readonly string[];
}

/**
 * A workflow as data, read without running any task: its name, description and inputs, its tasks
 * in an order where each comes after those it needs (ties by id), its steps in the same order,
 * its revision, if it has one, and `digest`, the SHA-256 of all of it but the digest, which
 * changes with any task, need, join, step, instruction, schema, pin, hint or revision, inside a subgraph
 * too.
 */
export interface PuniWorkflowDescription {
  readonly name: string;
  readonly description: string;
  readonly inputs: Readonly<Record<string, PuniWorkflowInputDeclaration>>;
  readonly tasks: readonly PuniDescribedTask[];
  readonly steps: readonly PuniDescribedWbsStep[];
  readonly routes?: readonly PuniDescribedRoute[] | undefined;
  readonly joins?: readonly PuniDescribedJoin[] | undefined;
  readonly revision?: number | undefined;
  readonly digest: string;
}

/**
 * One way a workflow on LangGraph goes from one task to another: `from` and `to` are task ids,
 * LangGraph's `__start__` or `__end__`; `conditional` when a branch or a task's own `Command`
 * chooses it, rather than a static edge or a join; and `when`, the named reasons a branch gives for
 * taking it, sorted, when the branch maps reasons to tasks rather than naming the tasks themselves.
 */
export interface PuniDescribedRoute {
  readonly from: string;
  readonly to: string;
  readonly conditional: boolean;
  readonly when?: readonly string[] | undefined;
}

/**
 * How a run is started: its inputs, the env it runs in, where its state file goes, the
 * {@link PuniRunSubject} it does the steps of, when it does a work item's, and the sandbox its tasks
 * work in once it is given a profile, the host's default when not given.
 */
export interface PuniWorkflowStart extends PuniRunStepOptions {
  readonly inputs: Readonly<Record<string, string>>;
  readonly env: PuniServiceCallEnv;
  readonly state: string;
  readonly subject?: PuniRunSubject | undefined;
  readonly sandbox?: PuniSandboxKind | undefined;
}

/**
 * A reply to one handed-out task of a run. With `attempt`, a reply to any other attempt than the
 * one now open is refused as stale; with `pause`, the id its ticket gave, a reply to a pause that
 * is no longer waiting is refused as stale, so a reply sent twice is never taken for a later
 * hand-out of the task. A reply to a task a person performs is refused unless the actor who
 * submits it is a person, and, where the task was handed out to a person, that same person by id.
 */
export interface PuniWorkflowSubmission {
  readonly state: string;
  readonly task: string;
  readonly attempt?: number | undefined;
  readonly pause?: string | undefined;
  readonly reply: unknown;
}

/**
 * A workflow bound to the engine and the SDK it runs over: its name, description and inputs, the
 * three steps of a run, its report, its sync and its cancelling without the definition or the SDK
 * to pass, and the workflow as data. A cancel, like a step, reports spans it could not send to
 * `options.observe`.
 */
export interface PuniCatalogedWorkflow {
  readonly name: string;
  readonly description: string;
  readonly inputs: Readonly<Record<string, PuniWorkflowInputDeclaration>>;
  start(start: PuniWorkflowStart): Promise<PuniWorkflowAnswer>;
  next(
    env: PuniServiceCallEnv,
    state: string,
    options?: PuniRunStepOptions,
  ): Promise<PuniWorkflowAnswer>;
  submit(
    env: PuniServiceCallEnv,
    submission: PuniWorkflowSubmission,
    options?: PuniRunStepOptions,
  ): Promise<PuniWorkflowAnswer>;
  report(env: PuniServiceCallEnv, state: string): Promise<PuniWorkflowRunReport>;
  syncToWbs(
    env: PuniServiceCallEnv,
    state: string,
    target: PuniWbsTarget,
  ): Promise<PuniWbsSyncReport>;
  cancel(
    env: PuniServiceCallEnv,
    state: string,
    reason: string,
    options?: Pick<PuniRunStepOptions, 'observe'>,
  ): Promise<void>;
  describe(): PuniWorkflowDescription;
}

/**
 * The workflows a host can run for a call in `env`, in the order it lists them, each name once:
 * those it ships, and those the governed repository of the env's workspace declares.
 */
export interface PuniWorkflowCatalog {
  list(env: PuniServiceCallEnv): Promise<readonly PuniCatalogedWorkflow[]>;
}

/**
 * A run of a workflow on LangGraph as puni records it beside LangGraph's checkpoints, which hold
 * the run's state: its id, which is LangGraph's thread id; the workflow's name, the
 * WorkflowDescription digest it started with, and the run digest it is pinned to (`runDigestOf`:
 * what the run depends on, without the workflow's wording); the subject; when and by whom it
 * started; the inputs; the env it started in; every attempt at each task, by task id; the tasks
 * paused at a hand-out, whose attempts stay open; what it has posted to the WBS; and the profiles
 * it performs its agent tasks with, with every change of them, when it chose any. A record of
 * version 3 or 4 has no run digest, so its run stays pinned to the whole description digest, and
 * never ended; a version 3 one is from before profiles, read as one that chose none.
 */
export interface PuniGraphRunRecord {
  readonly version: 5;
  readonly runId: string;
  readonly workflow: string;
  readonly definitionDigest: string;
  readonly runDigest?: string | undefined;
  readonly subject?: PuniRunSubject | undefined;
  readonly startedAt: string;
  readonly startedBy: PuniServiceCallActor;
  readonly inputs: Readonly<Record<string, string>>;
  readonly env: PuniServiceCallEnv;
  readonly attempts: Readonly<Record<string, readonly PuniTaskAttempt[]>>;
  readonly paused: readonly string[];
  /**
   * The commit the workspace was at when the run started, where its worktree starts; none for a
   * workspace with no commit and a run from before it was kept.
   */
  readonly startCommit?: string | undefined;
  readonly wbsSync?: Readonly<Record<string, PuniWbsSyncMark>> | undefined;
  readonly profileChoice?: PuniProfileChoice | undefined;
  readonly profileChanges?: readonly PuniProfileChange[] | undefined;
  readonly sandboxKind?: PuniSandboxKind | undefined;
  readonly sandbox?: PuniRecordedSandbox | undefined;
  /** How the run ended, when it was cancelled: it takes no further step. */
  readonly ended?: PuniRunEnd | undefined;
}

/** How a run was cancelled: when, by whom, and why. */
export interface PuniRunEnd {
  readonly at: string;
  readonly by: PuniServiceCallActor;
  readonly reason: string;
}

/**
 * The sandbox a run's tasks work in, opened when the run is first given a profile: its kind, its
 * directory, and, for a worktree, the commit it started from, its branch and the checkout it was
 * first opened from.
 */
export interface PuniRecordedSandbox {
  readonly kind: PuniSandboxKind;
  readonly directory: string;
  readonly baseCommit?: string | undefined;
  readonly branch?: string | undefined;
  readonly openedFrom?: string | undefined;
}

/** A change of the profiles a run performs with: when, by whom, and the choice made, `null` for none. */
export interface PuniProfileChange {
  readonly at: string;
  readonly by: PuniServiceCallActor;
  readonly choice: PuniProfileChoice | null;
}

/**
 * What a step of a run may change of it, beside running: the profiles it performs its agent tasks
 * with from this step on, `null` to hand every task out; where it reports what its performed
 * rounds do while they run; and a signal its caller stops it with, which leaves a round it was
 * performing for the next step to adopt and keeps the attempts of the tasks the step ended.
 */
export interface PuniRunStepOptions {
  readonly profileChoice?: PuniProfileChoice | null | undefined;
  readonly observe?: ((progress: PuniRunStepProgress) => void) | undefined;
  readonly signal?: AbortSignal | undefined;
}

/**
 * What a step reported while it ran: what a performed round did, for the task it performs; or,
 * with no task, something about the whole step, such as spans it could not send.
 */
export interface PuniRunStepProgress {
  readonly task?: string | undefined;
  readonly kind: string;
  readonly text?: string | undefined;
}

/**
 * Runs workflows on LangGraph over the SDK they call: each call names the run by its store, `state`, a SQLite file relative to the env's
 * workspace root, which keeps one run. `start` refuses a run it cannot perform, such as one whose
 * host profiles file cannot be used, before the store keeps it; `next` starts a kept run's graph
 * from its inputs when the start stopped before its first checkpoint.
 */
export interface PuniGraphWorkflowEngine {
  start<Sdk>(
    workflow: PuniGraphWorkflow<Sdk>,
    sdk: Sdk,
    start: PuniWorkflowStart,
  ): Promise<PuniWorkflowAnswer>;
  next<Sdk>(
    workflow: PuniGraphWorkflow<Sdk>,
    sdk: Sdk,
    env: PuniServiceCallEnv,
    state: string,
    options?: PuniRunStepOptions,
  ): Promise<PuniWorkflowAnswer>;
  submit<Sdk>(
    workflow: PuniGraphWorkflow<Sdk>,
    sdk: Sdk,
    env: PuniServiceCallEnv,
    submission: PuniWorkflowSubmission,
    options?: PuniRunStepOptions,
  ): Promise<PuniWorkflowAnswer>;
  report<Sdk>(
    workflow: PuniGraphWorkflow<Sdk>,
    sdk: Sdk,
    env: PuniServiceCallEnv,
    state: string,
  ): Promise<PuniWorkflowRunReport>;
  syncToWbs<Sdk>(
    workflow: PuniGraphWorkflow<Sdk>,
    sdk: Sdk,
    env: PuniServiceCallEnv,
    state: string,
    target: PuniWbsTarget,
  ): Promise<PuniWbsSyncReport>;
  /**
   * Cancels the run the store at `state` keeps, holding its lease: its open attempts end
   * `cancelled` with `reason`, the processes of its rounds still running are stopped, and its
   * record ends, so every later step, reply and sync is refused naming why; its report still
   * answers. A worktree the run worked in is removed, with its branch and the commits on it.
   * Where the host has telemetry, the run's span and the spans of the attempts it ended are sent;
   * a send that fails is reported to `options.observe`.
   */
  cancel<Sdk>(
    workflow: PuniGraphWorkflow<Sdk>,
    sdk: Sdk,
    env: PuniServiceCallEnv,
    state: string,
    reason: string,
    options?: Pick<PuniRunStepOptions, 'observe'>,
  ): Promise<void>;
  /** The name of the workflow whose run the store at `state` keeps. */
  workflowOf(env: PuniServiceCallEnv, state: string): Promise<string>;
}

/**
 * What the LangGraph engine needs from its host: where runs are kept, its clock, the timers that
 * renew a step's lease while it runs, and what a performed agent task needs: the host's
 * configuration, where its profiles are; its ambient variables, which agents' logins are observed
 * in; the secret providers a profile's credential is resolved through; the agent adapters the
 * host installs; the sandboxes runs work in, and the registry their records repositories are found by; the slots that bound the rounds a login runs at once;
 * the log every performed round is appended to; what stops a round's process left running; and
 * what sends a run's spans to the collector the host's `telemetry.json` names.
 */
export interface PuniGraphEngineRequirements {
  readonly runStores: PuniRunStores;
  readonly clock: PuniClock;
  readonly timers: PuniTimers;
  readonly hostConfiguration: PuniHostConfiguration;
  readonly ambientEnvironment: PuniAmbientEnvironment;
  readonly secretProviders: readonly PuniSecretProvider[];
  readonly agentAdapters: readonly PuniAgentAdapterEntry[];
  readonly runSandboxes: PuniRunSandboxes;
  readonly checkoutRegistry: PuniRepositoryRegistryResource;
  readonly roundSlots: PuniRoundSlots;
  readonly performanceLog: PuniPerformedRoundLog;
  readonly processStopper: PuniProcessStopper;
  readonly traceSender: PuniTraceSender;
}

/**
 * What the workflow module needs from its host: what its engine needs, and the file system its
 * run locator reads state files on.
 */
export interface PuniWorkflowRequirements extends PuniGraphEngineRequirements {
  readonly fileSystem: PuniFileSystem;
}
