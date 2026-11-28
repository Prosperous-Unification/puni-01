import type { Command } from '@puni-monorepo/shared-command';
import type { Env, Service } from '@puni-monorepo/shared-service';
import type {
  WorkflowAnswer,
  WorkflowCatalog,
  WorkflowEngine,
  WorkflowInput,
} from '@puni-monorepo/shared-workflow';

/** A parsed `workflow list` request; `json` prints the workflows as JSON. */
export interface ListRequest {
  readonly kind: 'list';
  readonly json: boolean;
}

/** A parsed `workflow run` request: the workflow, its state file, and its inputs as `NAME=VALUE`. */
export interface RunRequest {
  readonly kind: 'run';
  readonly name: string;
  readonly state: string;
  readonly inputs: readonly string[];
}

/** A parsed `workflow next` request: the state file of the run to continue. */
export interface NextRequest {
  readonly kind: 'next';
  readonly state: string;
}

/** A parsed `workflow submit` request: the run, the agent task, and the file holding the reply. */
export interface SubmitRequest {
  readonly kind: 'submit';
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

/** A reply file, read as the JSON value it holds. */
export interface ReplyFiles {
  read(path: string): unknown;
}

/** The services of the workflow leaves, as the SDK calls them. */
export interface WorkflowServices {
  readonly workflowListService: Service<ListInput, readonly ListedWorkflow[]>;
  readonly workflowRunService: Service<RunInput, WorkflowAnswer>;
  readonly workflowNextService: Service<NextInput, WorkflowAnswer>;
  readonly workflowSubmitService: Service<SubmitInput, WorkflowAnswer>;
}

/**
 * What the workflow module needs: the workflows of this host bound to its SDK, the engine that
 * reads which workflow a state file runs, and the call's env; the reply files resource needs the
 * host's file system.
 */
export interface WorkflowRunRequirements {
  readonly workflowCatalog: WorkflowCatalog;
  readonly workflowEngine: WorkflowEngine;
  readonly serviceEnv: Env;
}

/** What the workflow module exports: the four commands and their services. */
export interface WorkflowRunExports extends WorkflowServices {
  readonly workflowListCommand: Command<ListRequest>;
  readonly workflowRunCommand: Command<RunRequest>;
  readonly workflowNextCommand: Command<NextRequest>;
  readonly workflowSubmitCommand: Command<SubmitRequest>;
}
