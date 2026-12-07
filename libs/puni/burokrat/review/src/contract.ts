import type { PuniServiceTable } from '@puni-monorepo/shared-service';
import type {
  PuniCheckoutFilesResource,
  PuniRepositoryRegistryResource,
} from '@puni-monorepo/shared-checkout';
import type { PuniCommandBindingTable } from '@puni-monorepo/shared-command';
import type {
  PuniRecordsCatalog,
  PuniReviewCandidate,
  PuniReviewCriterion,
  PuniReviewRecord,
  PuniRunLink,
  PuniReviewTemplates,
} from '@puni-monorepo/shared-records';

/** Request and destination journal of a new review. */
export interface PuniReviewStartRequest {
  readonly kind: 'burokrat review start';
  readonly request: string;
  readonly state: string;
}

/** Read the current review task. */
export interface PuniReviewNextRequest {
  readonly kind: 'burokrat review next';
  readonly state: string;
}

/** A structured response to the current review task. */
export interface PuniReviewSubmitRequest {
  readonly kind: 'burokrat review submit';
  readonly state: string;
  readonly responseFile: string;
}

/** Metadata for a completed review to be filed. */
export interface PuniReviewFileRequest {
  readonly kind: 'burokrat review file';
  readonly state: string;
  readonly title: string;
  readonly topics: string;
  readonly summary: string;
}

/** The frozen source and instructions passed to assessors. */
export interface PuniReviewBrief {
  readonly root: string;
  readonly commit: string;
  readonly snapshot?: string;
  readonly subject: string;
  readonly instruction: string;
  readonly criteria: readonly PuniReviewCriterion[];
  readonly template?: NonNullable<PuniReviewRecord['template']>;
  readonly model?: string;
  readonly effort?: string;
  readonly maxRuns: number;
}

/** An accepted finding before scoring. IDs are assigned in discovery order. */
export interface PuniPooledFinding extends PuniReviewCandidate {
  readonly id: string;
}

/** The tasks returned by the CLI for a skill to execute, or the completed review. */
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

/** The persisted review progress while it is replayed. */
export interface PuniReviewProgress {
  readonly task: PuniReviewStage;
  readonly runs: readonly number[];
}

/** Review operations the command handlers can call. */
export interface PuniJournaledReview {
  /** Starts a review and returns the first task. */
  start(cwd: string, request: PuniReviewStartInput): PuniReviewStage;
  /** Reads the current task without advancing the review. */
  next(cwd: string, request: PuniReviewNextInput): PuniReviewStage;
  /** Accepts a response and returns the next task. */
  submit(cwd: string, request: PuniReviewSubmitInput): PuniReviewStage;
  /**
   * Files the completed review, naming `run` when a workflow run files it, and returns the saved
   * path and ranked findings.
   */
  file(
    cwd: string,
    request: PuniReviewFileInput,
    author: string,
    run?: PuniRunLink,
  ): PuniFiledReview;
}

/** The journal stores validated events with create-only writes. */
export interface PuniReviewJournalResource {
  /** Reads JSON for an input or response. */
  readInput(path: string): unknown;
  /** Creates a new journal at path. */
  create(path: string, input: PuniReviewBrief): void;
  /** Reads the root task and the sequentially committed results. */
  read(path: string): { readonly input: PuniReviewBrief; readonly results: readonly unknown[] };
  /** Appends one result at its expected index, failing on competing writes. */
  append(path: string, index: number, response: unknown): void;
}

/** Source capture and checking for stable review inputs. */
export interface PuniReviewSourceResource {
  /** Returns the pinned commit, and the working-tree digest when requested. */
  capture(root: string, workingTree: boolean): Pick<PuniReviewBrief, 'commit' | 'snapshot'>;
  /** Verifies a requested working tree still agrees with its pinned digest. */
  verify(input: PuniReviewBrief): void;
}

/** The checkout and records capabilities a review needs. */
export interface PuniReviewRequirements {
  readonly checkoutRegistry: PuniRepositoryRegistryResource;
  readonly checkoutFiles: PuniCheckoutFilesResource;
  readonly recordsCatalog: PuniRecordsCatalog;
  readonly reviewTemplates: PuniReviewTemplates;
}

/**
 * A `review start` call's input: the journal to create, and the review request, either in the
 * file at `request`, as the command line gives it, or as the JSON value `requested`, as a
 * workflow builds it.
 */
export type PuniReviewStartInput =
  | { readonly state: string; readonly request: string }
  | { readonly state: string; readonly requested: unknown };
/** A `review next` call's input: the journal to read. */
export type PuniReviewNextInput = Omit<PuniReviewNextRequest, 'kind'>;
/**
 * A `review submit` call's input: the journal, and the result, either in the file at
 * `responseFile`, as the command line gives it, or as the JSON value `response`, as a workflow
 * or another SDK caller holds it.
 */
export type PuniReviewSubmitInput =
  | { readonly state: string; readonly responseFile: string }
  | { readonly state: string; readonly response: unknown };
/** A `review file` call's input: the journal and the record's title, topics and summary. */
export type PuniReviewFileInput = Omit<PuniReviewFileRequest, 'kind'> & {
  /** The runs and scored findings, when a workflow ran the review itself over a journal it only started. */
  readonly completed?:
    | { readonly runs: readonly number[]; readonly findings: PuniReviewRecord['findings'] }
    | undefined;
};
/** What `review file` answers: the saved record's path and its findings by descending impact. */
export interface PuniFiledReview {
  readonly path: string;
  readonly findings: PuniReviewRecord['findings'];
}

/** The command signatures of the review group, by command path. */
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

/** The commands of the review group, as the command line runs them. */
export type PuniReviewCommandBindings = PuniCommandBindingTable<PuniReviewCommandSignatures>;

/** What the review module exports: the services of its commands, by command path. */
export interface PuniReviewExports {
  readonly burokratReviewServices: PuniServiceTable<PuniReviewCommandSignatures>;
}
