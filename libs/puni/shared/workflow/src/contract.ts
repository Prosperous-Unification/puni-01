import type {
  PuniRoundProgress,
  PuniAgentAdapterEntry,
  PuniRoundImpediment,
  PuniProfileChoice,
  PuniAmbientEnvironment,
  PuniClock,
  PuniHostConfiguration,
  PuniIds,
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
  PuniBuildJournalStores,
  PuniTraceSender,
  PuniWbsCommand,
  PuniWbsEventPage,
  PuniWbsStep,
} from '@puni-monorepo/shared-ports';
import type { PuniWbsCompletion, PuniWbsSyncMark } from './wbs-sync';
import type { PuniRepositoryRegistryResource } from '@puni-monorepo/shared-checkout';
import type { PuniFailureReport } from '@puni-monorepo/shared-failures';

import type { PuniGraphWorkflow } from './graph-description';

export type {
  PuniProcessWorkspace,
  PuniAgentAdapter,
  PuniAgentAdapterEntry,
  PuniAgentPermissions,
  PuniAgentProfile,
  PuniAdapterRoundRequest,
  PuniCloudName,
  PuniAgentConversation,
  PuniConversationId,
  PuniCredentialSource,
  PuniAgentEndpoint,
  PuniExecutionKey,
  PuniRoundImpediment,
  PuniJsonSchema,
  PuniLoginName,
  PuniObservedLogin,
  PuniPermissionSetting,
  PuniProfileChoice,
  PuniProfileHint,
  PuniProfileName,
  PuniRoundAsk,
  PuniRoundLimits,
  PuniAdapterRoundOutcome,
  PuniRoundProgress,
  PuniRoundReceipt,
  PuniRoundTelemetry,
  PuniSessionAttributes,
  PuniSessionHandle,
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
  PuniIds,
  PuniScheduledCall,
  PuniScratch,
  PuniTestRuns,
  PuniTestSource,
  PuniTreeDifference,
  PuniTimers,
  PuniTraceSender,
  PuniWbsCommand,
  PuniWbsPlans,
  PuniWbsServer,
  PuniWbsStep,
} from '@puni-monorepo/shared-ports';
import type { PuniServiceCallActor, PuniServiceCallEnv } from '@puni-monorepo/shared-service';

export interface PuniWorkflowInputDeclaration {
  readonly description: string;
  readonly optional?: boolean | undefined;
}

export interface PuniTaskWbsStep {
  readonly code: string;
  readonly title: string;
}

export type PuniTaskPerformer = 'agent' | 'person';

interface PuniTaskFailure {
  readonly attempt: number;
  readonly reason: string;
}

export interface PuniRunSubject {
  readonly projectId: string;
  readonly projectRevision: number;
  readonly workPackageId: string;
  readonly workItemId: string;
}

/** `continued`: a reply taken as one round of a task handed out again; `blocked`: stopped at an impediment someone outside the run must clear. Absent while the attempt runs. */
export type PuniAttemptOutcome =
  'succeeded' | 'continued' | 'failed' | 'blocked' | 'timed_out' | 'cancelled';

/** Never pruned. Instants are ISO 8601. */
export interface PuniTaskAttempt {
  readonly number: number;
  readonly startedAt: string;
  readonly endedAt?: string | undefined;
  readonly outcome?: PuniAttemptOutcome | undefined;
  readonly actor: PuniServiceCallActor;
  readonly endedBy?: PuniServiceCallActor | undefined;
  readonly reason?: string | undefined;
  /** The full redacted report of the failure that ended it, which `reason` names by its occurrence id. */
  readonly report?: PuniFailureReport | undefined;
  readonly round?: PuniRoundTryPointer | undefined;
  readonly impediment?: PuniRoundImpediment | undefined;
}

export interface PuniRoundTryPointer {
  readonly executionKey: string;
  readonly tryNumber: number;
}

export interface PuniBlockedTask {
  readonly task: string;
  readonly attempt: number;
  readonly reason: string;
  readonly impediment: PuniRoundImpediment;
}

export interface PuniWbsTarget {
  readSteps(workPackageId: string): Promise<readonly PuniWbsStep[]>;
  applyCommands(workPackageId: string, commands: readonly PuniWbsCommand[]): Promise<void>;
}

/** The WBS changes, verified completion, or transition page returned by a workflow sync. */
export interface PuniWbsSyncReport {
  readonly runId: string;
  readonly workPackageId: string;
  readonly workItemId: string;
  readonly commands: readonly PuniWbsCommand[];
  readonly completion?: Readonly<{ pullNumber: number; head: string }>;
  readonly transitions?: PuniWbsEventPage;
  readonly blocked?: true;
}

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

/** A `failed` or `blocked` answer also gives the tickets ready and the tasks blocked beside it in the same step. */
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

/** Derived from the run on every read, never stored: a `timed_out` attempt reads `failed`; the platform's node reading `waiting` is this `ready`. */
export type PuniTaskStatus =
  'waiting' | 'ready' | 'in_progress' | 'blocked' | 'failed' | 'cancelled' | 'done';

interface PuniTaskReport {
  readonly task: string;
  readonly step?: PuniTaskWbsStep | undefined;
  readonly status: PuniTaskStatus;
  readonly attempts: readonly PuniTaskAttempt[];
}

/** The persisted run identity, task history, and whether the graph completed successfully. */
export interface PuniWorkflowRunReport {
  readonly runId: string;
  readonly workflow: string;
  readonly definitionDigest: string;
  readonly subject?: PuniRunSubject | undefined;
  readonly startedAt: string;
  readonly startedBy: PuniServiceCallActor;
  readonly ended?: PuniRunEnd | undefined;
  readonly completed?: true;
  /** Exact provider evidence exposed by a completed graph for its claimed WBS Step. */
  readonly wbsCompletion?: PuniWbsCompletion | undefined;
  readonly tasks: readonly PuniTaskReport[];
}

export interface PuniDescribedTask {
  readonly id: string;
  readonly kind: 'run' | 'agent' | 'subgraph';
  readonly performer?: PuniTaskPerformer | undefined;
  readonly needs: readonly string[];
  readonly step?: PuniTaskWbsStep | undefined;
  /** See `PuniTaskVisits`; left out of the run digest, so a run in flight keeps going when a bound changes. */
  readonly visits?: number | undefined;
  readonly instructionsSha256?: string | undefined;
  readonly replySchema?: Readonly<Record<string, unknown>> | undefined;
  readonly pin?: PuniTaskPin | undefined;
  readonly profileHint?: string | undefined;
  readonly inside?: PuniDescribedSubgraph | undefined;
}

export interface PuniDescribedJoin {
  readonly from: readonly string[];
  readonly to: string;
}

export interface PuniDescribedSubgraph {
  readonly tasks: readonly PuniDescribedTask[];
  readonly routes: readonly PuniDescribedRoute[];
  readonly joins?: readonly PuniDescribedJoin[] | undefined;
}

export interface PuniDescribedWbsStep {
  readonly code: string;
  readonly title: string;
  readonly task: string;
  readonly after: readonly string[];
}

/** `digest` is the SHA-256 of all of it but the digest, subgraphs included; tasks come after those they need, ties by id. */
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

/** `from` and `to` are task ids or LangGraph's `__start__`/`__end__`; `when`, sorted, is set only when a branch maps reasons to tasks. */
export interface PuniDescribedRoute {
  readonly from: string;
  readonly to: string;
  readonly conditional: boolean;
  readonly when?: readonly string[] | undefined;
}

interface PuniWorkflowStart extends PuniRunStepOptions {
  readonly inputs: Readonly<Record<string, string>>;
  readonly env: PuniServiceCallEnv;
  readonly state: string;
  readonly runId?: string | undefined;
  readonly expectedDefinitionDigest?: string | undefined;
  readonly subject?: PuniRunSubject | undefined;
  readonly sandbox?: PuniSandboxKind | undefined;
}

/** A reply to an attempt other than the open one, or to a pause no longer waiting, is refused as stale, so a reply sent twice never answers a later hand-out. */
interface PuniWorkflowSubmission {
  readonly state: string;
  readonly task: string;
  readonly attempt?: number | undefined;
  readonly pause?: string | undefined;
  readonly reply: unknown;
}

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

export interface PuniWorkflowCatalog {
  list(env: PuniServiceCallEnv): Promise<readonly PuniCatalogedWorkflow[]>;
}

/** Kept beside LangGraph's checkpoints, which hold the run's state; `runId` is LangGraph's thread id. */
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
  /** None for a workspace with no commit, and for a run from before it was kept. */
  readonly startCommit?: string | undefined;
  readonly wbsSync?: Readonly<Record<string, PuniWbsSyncMark>> | undefined;
  readonly profileChoice?: PuniProfileChoice | undefined;
  readonly profileChanges?: readonly PuniProfileChange[] | undefined;
  readonly sandboxKind?: PuniSandboxKind | undefined;
  readonly sandbox?: PuniRecordedSandbox | undefined;
  readonly ended?: PuniRunEnd | undefined;
}

export interface PuniRunEnd {
  readonly at: string;
  readonly by: PuniServiceCallActor;
  readonly reason: string;
}

export interface PuniRecordedSandbox {
  readonly kind: PuniSandboxKind;
  readonly directory: string;
  readonly baseCommit?: string | undefined;
  readonly branch?: string | undefined;
  readonly openedFrom?: string | undefined;
}

export interface PuniProfileChange {
  readonly at: string;
  readonly by: PuniServiceCallActor;
  readonly choice: PuniProfileChoice | null;
}

export interface PuniRunStepOptions {
  readonly profileChoice?: PuniProfileChoice | null | undefined;
  readonly observe?: ((progress: PuniRunStepProgress) => void) | undefined;
  readonly signal?: AbortSignal | undefined;
}

export type PuniRunStepProgress = PuniRoundProgress & { readonly task?: string | undefined };

/** `state` names a run's store: a SQLite file, relative to the env's workspace root, that keeps one run. */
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
  /** Refuses every later step, reply and sync, though the report still answers; removes the run's worktree with its branch and the commits on it. */
  cancel<Sdk>(
    workflow: PuniGraphWorkflow<Sdk>,
    sdk: Sdk,
    env: PuniServiceCallEnv,
    state: string,
    reason: string,
    options?: Pick<PuniRunStepOptions, 'observe'>,
  ): Promise<void>;
  workflowOf(env: PuniServiceCallEnv, state: string): Promise<string>;
}

/** Run stores can supply the journal lock and predecessor evidence used by build workflows. */
export interface PuniGraphEngineRequirements {
  readonly runStores: PuniRunStores & { readonly buildJournals?: PuniBuildJournalStores };
  readonly clock: PuniClock;
  readonly timers: PuniTimers;
  readonly ids: PuniIds;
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

export interface PuniWorkflowRequirements extends PuniGraphEngineRequirements {
  readonly fileSystem: PuniFileSystem;
}

export type { PuniWbsSyncMark } from './wbs-sync';
