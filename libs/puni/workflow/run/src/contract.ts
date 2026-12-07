import type { PuniCommandBindingTable } from '@puni-monorepo/shared-command';
import type {
  PuniServiceCallSecrets,
  PuniServiceCallEnv,
  PuniServiceTable,
} from '@puni-monorepo/shared-service';
import type {
  PuniProfileChoice,
  PuniRunSubject,
  PuniWbsStepMatch,
  PuniWbsPlans,
  PuniWbsSyncReport,
  PuniWorkflowAnswer,
  PuniGraphWorkflow,
  PuniWorkflowCatalog,
  PuniWorkflowDescription,
  PuniWorkflowHeading,
  PuniWorkflowInputDeclaration,
  PuniWorkflowRunReport,
} from '@puni-monorepo/shared-workflow';

/** A parsed `workflow list` request; `json` prints the workflows as JSON. */
export interface PuniWorkflowListRequest {
  readonly kind: 'workflow list';
  readonly json: boolean;
}

/**
 * A parsed `workflow run` request: the workflow, its state file, its inputs as `NAME=VALUE`, and
 * the project, its revision, the work package and the work item of its subject, given all
 * together or not at all.
 */
export interface PuniWorkflowRunRequest {
  readonly kind: 'workflow run';
  readonly name: string;
  readonly state: string;
  readonly inputs: readonly string[];
  readonly project?: string | undefined;
  readonly projectRevision?: number | undefined;
  readonly workPackage?: string | undefined;
  readonly workItem?: string | undefined;
  readonly profile?: string | undefined;
  readonly profileFor?: readonly string[] | undefined;
  readonly sandbox?: 'worktree' | 'workspace' | undefined;
}

/**
 * A parsed `workflow next` request: the state file of the run to continue, and the profiles it
 * performs its agent tasks with from now on, or none, when given.
 */
export interface PuniWorkflowNextRequest {
  readonly kind: 'workflow next';
  readonly state: string;
  readonly profile?: string | undefined;
  readonly profileFor?: readonly string[] | undefined;
  readonly noProfile?: boolean | undefined;
}

/**
 * A parsed `workflow submit` request: the run, the agent task, the pause its ticket gave, which
 * every reply names so a stale one is never taken for a later hand-out, the attempt when given,
 * and the file holding the reply.
 */
export interface PuniWorkflowSubmitRequest {
  readonly kind: 'workflow submit';
  readonly state: string;
  readonly task: string;
  readonly attempt?: number | undefined;
  readonly pause: string;
  readonly replyFile: string;
}

/**
 * A parsed `workflow sync` request: the state file of the run to sync, and the MCP endpoint of
 * the WBS server its subject's work package is on.
 */
export interface PuniWorkflowSyncRequest {
  readonly kind: 'workflow sync';
  readonly state: string;
  readonly mcpUrl: string;
}

/** A parsed `workflow cancel` request: the state file of the run to cancel, and why. */
export interface PuniWorkflowCancelRequest {
  readonly kind: 'workflow cancel';
  readonly state: string;
  readonly reason: string;
}

/** A parsed `workflow status` request: the state file of the run to report. */
export interface PuniWorkflowStatusRequest {
  readonly kind: 'workflow status';
  readonly state: string;
}

/**
 * A parsed `workflow match` request: the workflow, the step manifest file the platform
 * exported, and the work item type whose leaves it matches, an untyped leaf when not given.
 */
export interface PuniWorkflowMatchRequest {
  readonly kind: 'workflow match';
  readonly name: string;
  readonly stepManifest: string;
  readonly workItemType?: string | undefined;
}

/** A parsed `workflow describe` request: the workflow to describe as data. */
export interface PuniWorkflowDescribeRequest {
  readonly kind: 'workflow describe';
  readonly name: string;
}

/** A workflow as `workflow list` shows it. */
export interface PuniListedWorkflow {
  readonly name: string;
  readonly description: string;
  readonly inputs: Readonly<Record<string, PuniWorkflowInputDeclaration>>;
}

/** A `workflow list` call's input, which holds nothing. */
export type PuniWorkflowListInput = Readonly<Record<string, never>>;
/**
 * A `workflow run` call's input: the workflow, its state file, its inputs by name, its subject,
 * the profiles it performs its agent tasks with, when it performs any, and where they work.
 */
export interface PuniWorkflowRunInput {
  readonly name: string;
  readonly state: string;
  readonly inputs: Readonly<Record<string, string>>;
  readonly subject?: PuniRunSubject | undefined;
  readonly profileChoice?: PuniProfileChoice | undefined;
  readonly sandbox?: 'worktree' | 'workspace' | undefined;
}
/**
 * A `workflow next` call's input: the run's state file, and the profiles it performs with from
 * now on, `null` for none, when it changes them.
 */
export interface PuniWorkflowNextInput {
  readonly state: string;
  readonly profileChoice?: PuniProfileChoice | null | undefined;
}
/** A `workflow submit` call's input. */
export type PuniWorkflowSubmitInput = Omit<PuniWorkflowSubmitRequest, 'kind'>;
/** A `workflow sync` call's input. */
export type PuniWorkflowSyncInput = Omit<PuniWorkflowSyncRequest, 'kind'>;
/** A `workflow cancel` call's input. */
export type PuniWorkflowCancelInput = Omit<PuniWorkflowCancelRequest, 'kind'>;
/** A `workflow status` call's input. */
export type PuniWorkflowStatusInput = Omit<PuniWorkflowStatusRequest, 'kind'>;
/** A `workflow describe` call's input. */
export type PuniWorkflowDescribeInput = Omit<PuniWorkflowDescribeRequest, 'kind'>;
/** A `workflow match` call's input. */
export type PuniWorkflowMatchInput = Omit<PuniWorkflowMatchRequest, 'kind'>;

/**
 * One workflow a system-state repository declares: its heading, read from its module's source
 * without running it, and `load`, which runs the module and answers its workflow. `load` refuses
 * a module that is no workflow puni can read, or whose workflow is named other than its heading.
 */
export interface PuniRepositoryWorkflow {
  readonly heading: PuniWorkflowHeading;
  load(): PuniGraphWorkflow<unknown>;
}

/** The workflows a system-state repository declares, read from its checkout. */
export interface PuniRepositoryWorkflowFilesResource {
  /**
   * The workflows of the repository at `root`, one per `.ts` file of its `puni-workflows`, none
   * when it has no such directory. Reading them runs none of their modules. A file whose heading
   * cannot be read is refused naming it and what is wrong, as `burokrat check`'s
   * `workflows.valid` judges it.
   */
  load(root: string): readonly PuniRepositoryWorkflow[];
}

/**
 * The workflows the governed repository of a call's workspace declares, each by its heading and
 * a way to load it; none outside a governed repository.
 */
export interface PuniRepositoryWorkflows {
  load(env: PuniServiceCallEnv): readonly PuniRepositoryWorkflow[];
}

/**
 * JSON files a call reads, each as the value it holds, `role` naming the file in a refusal; and
 * files of JSON lines a call appends to, such as a run's progress.
 */
export interface PuniJsonFilesResource {
  read(path: string, role: string): unknown;
  appendLine(path: string, value: unknown): void;
}

/** The command signatures of the workflow group, by command path. */
export interface PuniWorkflowGroupCommandSignatures {
  readonly 'workflow list': {
    readonly request: PuniWorkflowListRequest;
    readonly input: PuniWorkflowListInput;
    readonly output: readonly PuniListedWorkflow[];
  };
  readonly 'workflow run': {
    readonly request: PuniWorkflowRunRequest;
    readonly input: PuniWorkflowRunInput;
    readonly output: PuniWorkflowAnswer;
  };
  readonly 'workflow next': {
    readonly request: PuniWorkflowNextRequest;
    readonly input: PuniWorkflowNextInput;
    readonly output: PuniWorkflowAnswer;
  };
  readonly 'workflow submit': {
    readonly request: PuniWorkflowSubmitRequest;
    readonly input: PuniWorkflowSubmitInput;
    readonly output: PuniWorkflowAnswer;
  };
  readonly 'workflow sync': {
    readonly request: PuniWorkflowSyncRequest;
    readonly input: PuniWorkflowSyncInput;
    readonly output: PuniWbsSyncReport;
  };
  readonly 'workflow cancel': {
    readonly request: PuniWorkflowCancelRequest;
    readonly input: PuniWorkflowCancelInput;
    readonly output: PuniWorkflowRunReport;
  };
  readonly 'workflow status': {
    readonly request: PuniWorkflowStatusRequest;
    readonly input: PuniWorkflowStatusInput;
    readonly output: PuniWorkflowRunReport;
  };
  readonly 'workflow describe': {
    readonly request: PuniWorkflowDescribeRequest;
    readonly input: PuniWorkflowDescribeInput;
    readonly output: PuniWorkflowDescription;
  };
  readonly 'workflow match': {
    readonly request: PuniWorkflowMatchRequest;
    readonly input: PuniWorkflowMatchInput;
    readonly output: PuniWbsStepMatch;
  };
}

/** The commands of the workflow group, as the command line runs them. */
export type PuniWorkflowGroupCommandBindings =
  PuniCommandBindingTable<PuniWorkflowGroupCommandSignatures>;

/**
 * What finds the workflow of a run from its state: the old engine answers at once, the LangGraph
 * engine after reading its store.
 */
export interface PuniRunLocator {
  workflowOf(env: PuniServiceCallEnv, state: string): string | Promise<string>;
}

/**
 * What the workflow module needs: the workflows of this host bound to its SDK, the engine that
 * reads which workflow a state file runs, the plans of WBS servers and the call's secrets, which
 * hold the WBS API key as `wbs`; the JSON files resource needs the host's file system.
 */
export interface PuniWorkflowGroupRequirements {
  readonly workflowCatalog: PuniWorkflowCatalog;
  readonly workflowRunLocator: PuniRunLocator;
  readonly wbsPlans: PuniWbsPlans;
  readonly serviceSecrets: PuniServiceCallSecrets;
}

/** What the workflow module exports: the services of its commands, by command path. */
export interface PuniWorkflowGroupExports {
  /** The workflows the governed repository of a call's workspace declares, for the catalog. */
  readonly workflowRepositoryWorkflows: PuniRepositoryWorkflows;
  readonly workflowRunServices: PuniServiceTable<PuniWorkflowGroupCommandSignatures>;
}
