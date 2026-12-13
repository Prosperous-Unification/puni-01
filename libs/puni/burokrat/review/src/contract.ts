import type { PuniServiceTable } from '@puni-monorepo/shared-service';
import type { PuniWorkflowPoint } from '@puni-monorepo/shared-points';
import type {
  PuniCheckoutFilesResource,
  PuniRepositoryRegistryResource,
  PuniRepositoryType,
} from '@puni-monorepo/shared-checkout';
import type { PuniCommandBindingTable } from '@puni-monorepo/shared-command';
import type {
  PuniRecordsCatalog,
  PuniRemoteRecords,
  PuniReviewCandidate,
  PuniReviewCriterion,
  PuniReviewRecord,
  PuniRunLink,
  PuniReviewTemplates,
} from '@puni-monorepo/shared-records';

interface PuniReviewStartRequest {
  readonly kind: 'burokrat review start';
  readonly request: string;
  readonly state: string;
}

interface PuniReviewNextRequest {
  readonly kind: 'burokrat review next';
  readonly state: string;
}

interface PuniReviewSubmitRequest {
  readonly kind: 'burokrat review submit';
  readonly state: string;
  readonly responseFile: string;
}

export interface PuniReviewFileRequest {
  readonly kind: 'burokrat review file';
  readonly state: string;
  readonly title: string;
  readonly topics: string;
  readonly summary: string;
}

export interface PuniReviewBrief {
  readonly root: string;
  readonly commit: string;
  readonly snapshot?: string;
  readonly snapshotRef?: string;
  readonly snapshotCommit?: string;
  readonly subject: string;
  readonly instruction: string;
  readonly criteria: readonly PuniReviewCriterion[];
  readonly template?: NonNullable<PuniReviewRecord['template']>;
  readonly model?: string;
  readonly effort?: string;
  readonly maxRuns: number;
}

/** IDs are assigned in discovery order. */
export interface PuniPooledFinding extends PuniReviewCandidate {
  readonly id: string;
}

export type PuniReviewStage =
  | (PuniReviewBrief & { readonly kind: 'discover'; readonly run: number })
  | (PuniReviewBrief & {
      readonly kind: 'compare';
      readonly run: number;
      readonly candidates: readonly PuniReviewCandidate[];
      readonly pool: readonly PuniPooledFinding[];
    })
  | (PuniReviewBrief & { readonly kind: 'score'; readonly findings: readonly PuniPooledFinding[] })
  | (PuniReviewRecord & { readonly kind: 'complete' });

export interface PuniReviewProgress {
  readonly task: PuniReviewStage;
  readonly runs: readonly number[];
}

export interface PuniJournaledReview {
  start(cwd: string, request: PuniReviewStartInput, runId: string | undefined): PuniReviewStage;
  next(cwd: string, request: PuniReviewNextInput): PuniReviewStage;
  submit(cwd: string, request: PuniReviewSubmitInput): PuniReviewStage;
  file(
    cwd: string,
    request: PuniReviewFileInput,
    author: string,
    run?: PuniRunLink,
  ): PuniFiledReview;
}

export interface PuniReviewStartIntent {
  readonly runId: string;
  readonly root: string;
  readonly ref: string;
  readonly snapshotCommit: string;
}

export interface PuniReviewRecordDraft {
  readonly kind: 'finding' | 'assessment-review';
  readonly title: string;
  readonly topics: string;
  readonly summary: string;
  readonly commit: string;
  readonly rules: number;
  readonly author: string;
  readonly body: string;
  readonly date: string;
  readonly createdAt: string;
}

export interface PuniReviewFilingClaim {
  readonly filing: string;
  readonly draft: PuniReviewRecordDraft;
  readonly records: { readonly root: string; readonly type: PuniRepositoryType };
  readonly findings: PuniReviewRecord['findings'];
}

export interface PuniReviewJournalResource {
  readInput(path: string): unknown;
  create(path: string, input: PuniReviewBrief): void;
  read(path: string): { readonly input: PuniReviewBrief; readonly results: readonly unknown[] };
  /** Appends at its expected index; a competing write fails. */
  append(path: string, index: number, response: unknown): void;
  runLocked<Value>(path: string, work: () => Value): Value;
  isJournal(path: string): boolean;
  startIntent(path: string): PuniReviewStartIntent | undefined;
  writeStartIntent(path: string, intent: PuniReviewStartIntent): void;
  removeStartIntent(path: string): void;
  filingClaim(path: string): PuniReviewFilingClaim | undefined;
  writeFilingClaim(path: string, claim: PuniReviewFilingClaim): void;
  removeFilingClaim(path: string): void;
  filedReview(path: string): PuniFiledReview | undefined;
  writeFiledReview(path: string, filed: PuniFiledReview): void;
}

export interface PuniReviewSourceResource {
  head(root: string): string;
  capture(
    root: string,
    commit: string,
    start: { readonly runId: string; readonly nonce: string },
  ): { readonly snapshot: string; readonly snapshotCommit: string };
  publish(root: string, ref: string, snapshotCommit: string): void;
  verify(input: PuniReviewBrief): void;
  release(root: string, ref: string, snapshotCommit: string): void;
}

/** Remote records supply the default-branch view when filing for publication. */
export interface PuniReviewRequirements {
  readonly checkoutRegistry: PuniRepositoryRegistryResource;
  readonly checkoutFiles: PuniCheckoutFilesResource;
  readonly recordsCatalog: PuniRecordsCatalog;
  readonly remoteRecords: PuniRemoteRecords;
  readonly reviewTemplates: PuniReviewTemplates;
}

type PuniReviewStartInput =
  | { readonly state: string; readonly request: string }
  | { readonly state: string; readonly requested: unknown };
type PuniReviewNextInput = Omit<PuniReviewNextRequest, 'kind'>;
type PuniReviewSubmitInput =
  | { readonly state: string; readonly responseFile: string }
  | { readonly state: string; readonly response: unknown };
type PuniReviewFileInput = Omit<PuniReviewFileRequest, 'kind'> & {
  readonly destination?: 'publication';
  readonly completed?:
    | {
        readonly runs: readonly number[];
        readonly findings: PuniReviewRecord['findings'];
        readonly points?: readonly PuniWorkflowPoint[] | undefined;
      }
    | undefined;
};
export interface PuniFiledReview {
  /** Publication files in a temporary checkout, so its journal keeps the exact text for a retry. */
  readonly text?: string;
  readonly path: string;
  readonly findings: PuniReviewRecord['findings'];
}

export interface PuniReviewCommandSignatures {
  readonly 'burokrat review start': {
    readonly request: PuniReviewStartRequest;
    readonly input: PuniReviewStartInput;
    readonly output: PuniReviewStage;
  };
  readonly 'burokrat review next': {
    readonly request: PuniReviewNextRequest;
    readonly input: PuniReviewNextInput;
    readonly output: PuniReviewStage;
  };
  readonly 'burokrat review submit': {
    readonly request: PuniReviewSubmitRequest;
    readonly input: PuniReviewSubmitInput;
    readonly output: PuniReviewStage;
  };
  readonly 'burokrat review file': {
    readonly request: PuniReviewFileRequest;
    readonly input: PuniReviewFileInput;
    readonly output: PuniFiledReview;
  };
}

export type PuniReviewCommandBindings = PuniCommandBindingTable<PuniReviewCommandSignatures>;

export interface PuniReviewExports {
  readonly burokratReviewServices: PuniServiceTable<PuniReviewCommandSignatures>;
}
