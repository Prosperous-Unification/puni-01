import type { Commands } from '@puni-monorepo/shared-command';
import type { Env, Services } from '@puni-monorepo/shared-service';
import type {
  WorkflowAnswer,
  WorkflowDefinition,
  WorkflowCatalog,
  WorkflowEngine,
  WorkflowInput,
} from '@puni-monorepo/shared-workflow';

/** A parsed `workflow list` request; `json` prints the workflows as JSON. */
export interface ListRequest {
  readonly kind: 'workflow list';
  readonly json: boolean;
}

/** A parsed `workflow run` request: the workflow, its state file, and its inputs as `NAME=VALUE`. */
export interface RunRequest {
  readonly kind: 'workflow run';
  readonly name: string;
  readonly state: string;
  readonly inputs: readonly string[];
}

/** A parsed `workflow next` request: the state file of the run to continue. */
export interface NextRequest {
  readonly kind: 'workflow next';
  readonly state: string;
}

/** A parsed `workflow submit` request: the run, the agent task, and the file holding the reply. */
export interface SubmitRequest {
  readonly kind: 'workflow submit';
  readonly state: string;
  readonly task: string;
  readonly replyFile: string;
}

/** A workflow as `workflow list` shows it. */
export interface ListedWorkflow {
  readonly name: string;
  readonly description: string;
  readonly inputs: Readonly<Record<string, WorkflowInput>>;
}

/** A `workflow list` call's input, which holds nothing. */
export type ListInput = Readonly<Record<string, never>>;
/** A `workflow run` call's input: the workflow, its state file, and its inputs by name. */
export interface RunInput {
  readonly name: string;
  readonly state: string;
  readonly inputs: Readonly<Record<string, string>>;
}
/** A `workflow next` call's input. */
export type NextInput = Omit<NextRequest, 'kind'>;
/** A `workflow submit` call's input. */
export type SubmitInput = Omit<SubmitRequest, 'kind'>;

/** The workflows a system-state repository declares, read from its checkout. */
export interface RepositoryWorkflowFiles {
  /**
   * The workflows of the repository at `root`, one per `.ts` file of its `puni-workflows`, none
   * when it has no such directory. A file that is not a module of a valid workflow, or that cannot
   * be loaded, is refused naming it and what is wrong, as `burokrat check`'s `workflows.valid`
   * judges it.
   */
  load(root: string): readonly WorkflowDefinition<unknown>[];
}

/** The workflows the governed repository of a call's workspace declares. */
export interface RepositoryWorkflows {
  load(env: Env): readonly WorkflowDefinition<unknown>[];
}

/** A reply file, read as the JSON value it holds. */
export interface ReplyFiles {
  read(path: string): unknown;
}

/** The leaves of the workflow group, by command path. */
export interface WorkflowRunLeaves {
  readonly 'workflow list': {
    readonly request: ListRequest;
    readonly input: ListInput;
    readonly output: readonly ListedWorkflow[];
  };
  readonly 'workflow run': {
    readonly request: RunRequest;
    readonly input: RunInput;
    readonly output: WorkflowAnswer;
  };
  readonly 'workflow next': {
    readonly request: NextRequest;
    readonly input: NextInput;
    readonly output: WorkflowAnswer;
  };
  readonly 'workflow submit': {
    readonly request: SubmitRequest;
    readonly input: SubmitInput;
    readonly output: WorkflowAnswer;
  };
}

/** The commands of the workflow group, as the command line runs them. */
export type WorkflowRunCommands = Commands<WorkflowRunLeaves>;

/**
 * What the workflow module needs: the workflows of this host bound to its SDK and the engine that
 * reads which workflow a state file runs; the reply files resource needs the host's file system.
 */
export interface WorkflowRunRequirements {
  readonly workflowCatalog: WorkflowCatalog;
  readonly workflowEngine: WorkflowEngine;
}

/** What the workflow module exports: the services of its leaves, by command path. */
export interface WorkflowRunExports {
  /** The workflows the governed repository of a call's workspace declares, for the catalog. */
  readonly workflowRepositoryWorkflows: RepositoryWorkflows;
  readonly workflowRunServices: Services<WorkflowRunLeaves>;
}
