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

interface PuniWorkflowListRequest {
  readonly kind: 'workflow list';
  readonly json: boolean;
}

interface PuniWorkflowRunRequest {
  readonly kind: 'workflow run';
  readonly name: string;
  readonly state: string;
  readonly inputs: readonly string[];
  readonly project?: string | undefined;
  readonly projectRevision?: number | undefined;
  readonly workPackage?: string | undefined;
  readonly workItem?: string | undefined;
  readonly wbsMcpUrl?: string | undefined;
  readonly wbsPerson?: string | undefined;
  readonly wbsStep?: string | undefined;
  readonly wbsNext?: boolean | undefined;
  readonly wbsToolCalls?: number | undefined;
  readonly wbsContextTokens?: number | undefined;
  readonly profile?: string | undefined;
  readonly profileFor?: readonly string[] | undefined;
  readonly sandbox?: 'worktree' | 'workspace' | undefined;
}

interface PuniWorkflowNextRequest {
  readonly kind: 'workflow next';
  readonly state: string;
  readonly profile?: string | undefined;
  readonly profileFor?: readonly string[] | undefined;
  readonly noProfile?: boolean | undefined;
}

/** Every reply names its ticket's `pause`, so a stale one is never taken for a later hand-out. */
interface PuniWorkflowSubmitRequest {
  readonly kind: 'workflow submit';
  readonly state: string;
  readonly task: string;
  readonly attempt?: number | undefined;
  readonly pause: string;
  readonly replyFile: string;
}

interface PuniWorkflowSyncRequest {
  readonly kind: 'workflow sync';
  readonly state: string;
  readonly mcpUrl: string;
  readonly pullNumber?: number | undefined;
  readonly head?: string | undefined;
  readonly complete?: boolean | undefined;
  readonly events?: boolean | undefined;
  readonly blocked?: boolean | undefined;
  readonly renew?: boolean | undefined;
}

interface PuniWorkflowCancelRequest {
  readonly kind: 'workflow cancel';
  readonly state: string;
  readonly reason: string;
}

interface PuniWorkflowStatusRequest {
  readonly kind: 'workflow status';
  readonly state: string;
}

interface PuniWorkflowMatchRequest {
  readonly kind: 'workflow match';
  readonly name: string;
  readonly stepManifest: string;
  readonly workItemType?: string | undefined;
}

interface PuniWorkflowDescribeRequest {
  readonly kind: 'workflow describe';
  readonly name: string;
}

export interface PuniListedWorkflow {
  readonly name: string;
  readonly description: string;
  readonly inputs: Readonly<Record<string, PuniWorkflowInputDeclaration>>;
}

type PuniWorkflowListInput = Readonly<Record<string, never>>;
/** Start a workflow directly or claim a selected or next-ready WBS Step before starting. */
export interface PuniWorkflowRunInput {
  readonly name: string;
  readonly state: string;
  readonly inputs: Readonly<Record<string, string>>;
  readonly subject?: PuniRunSubject | undefined;
  readonly wbs?: Readonly<{ mcpUrl: string; personId: string; stepId: string }> | undefined;
  readonly wbsBudget?: Readonly<{ toolCalls?: number; contextTokens?: number }> | undefined;
  readonly wbsNext?:
    | Readonly<{
        mcpUrl: string;
        personId: string;
        workPackageId: string;
        projectId: string;
        projectRevision: number;
      }>
    | undefined;
  readonly profileChoice?: PuniProfileChoice | undefined;
  readonly sandbox?: 'worktree' | 'workspace' | undefined;
}
export interface PuniWorkflowNextInput {
  readonly state: string;
  readonly profileChoice?: PuniProfileChoice | null | undefined;
}
type PuniWorkflowSubmitInput = Omit<PuniWorkflowSubmitRequest, 'kind'>;
type PuniWorkflowSyncInput = Omit<PuniWorkflowSyncRequest, 'kind'>;
type PuniWorkflowCancelInput = Omit<PuniWorkflowCancelRequest, 'kind'>;
type PuniWorkflowStatusInput = Omit<PuniWorkflowStatusRequest, 'kind'>;
type PuniWorkflowDescribeInput = Omit<PuniWorkflowDescribeRequest, 'kind'>;
type PuniWorkflowMatchInput = Omit<PuniWorkflowMatchRequest, 'kind'>;

interface PuniRepositoryWorkflow {
  readonly heading: PuniWorkflowHeading;
  load(): PuniGraphWorkflow<unknown>;
}

export interface PuniRepositoryWorkflowFilesResource {
  /** Reading them runs none of their modules. */
  load(root: string): readonly PuniRepositoryWorkflow[];
}

export interface PuniRepositoryWorkflows {
  load(env: PuniServiceCallEnv): readonly PuniRepositoryWorkflow[];
}

export interface PuniJsonFilesResource {
  read(path: string, role: string): unknown;
  appendLine(path: string, value: unknown): void;
}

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

export type PuniWorkflowGroupCommandBindings =
  PuniCommandBindingTable<PuniWorkflowGroupCommandSignatures>;

export interface PuniRunLocator {
  workflowOf(env: PuniServiceCallEnv, state: string): string | Promise<string>;
}

export interface PuniWorkflowGroupRequirements {
  readonly workflowCatalog: PuniWorkflowCatalog;
  readonly workflowRunLocator: PuniRunLocator;
  readonly wbsPlans: PuniWbsPlans;
  readonly serviceSecrets: PuniServiceCallSecrets;
}

export interface PuniWorkflowGroupExports {
  readonly workflowRepositoryWorkflows: PuniRepositoryWorkflows;
  readonly workflowRunServices: PuniServiceTable<PuniWorkflowGroupCommandSignatures>;
}
