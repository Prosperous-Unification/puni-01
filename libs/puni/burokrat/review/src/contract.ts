import type { Services } from '@puni-monorepo/shared-service';
import type {
  CheckoutFilesResource,
  RepositoryRegistryResource,
} from '@puni-monorepo/shared-checkout';
import type { Commands } from '@puni-monorepo/shared-command';
import type {
  RecordsCatalog,
  ReviewCandidate,
  ReviewCriterion,
  ReviewRecord,
  ReviewTemplates,
} from '@puni-monorepo/shared-records';

/** Request and destination journal of a new review. */
export interface StartRequest {
  readonly kind: 'burokrat review start';
  readonly request: string;
  readonly state: string;
}

/** Read the current review task. */
export interface NextRequest {
  readonly kind: 'burokrat review next';
  readonly state: string;
}

/** A structured response to the current review task. */
export interface SubmitRequest {
  readonly kind: 'burokrat review submit';
  readonly state: string;
  readonly responseFile: string;
}

/** Metadata for a completed review to be filed. */
export interface FileRequest {
  readonly kind: 'burokrat review file';
  readonly state: string;
  readonly title: string;
  readonly topics: string;
  readonly summary: string;
}

/** The frozen source and instructions passed to assessors. */
export interface ReviewInput {
  readonly root: string;
  readonly commit: string;
  readonly snapshot?: string;
  readonly subject: string;
  readonly instruction: string;
  readonly criteria: readonly ReviewCriterion[];
  readonly template?: NonNullable<ReviewRecord['template']>;
  readonly model?: string;
  readonly effort?: string;
  readonly maxRuns: number;
}

/** An accepted finding before scoring. IDs are assigned in discovery order. */
export interface PooledFinding extends ReviewCandidate {
  readonly id: string;
}

/** The tasks returned by the CLI for a skill to execute, or the completed review. */
export type ReviewTask =
  | (ReviewInput & { readonly kind: 'discover'; readonly run: number })
  | (ReviewInput & {
      readonly kind: 'compare';
      readonly run: number;
      readonly candidates: readonly ReviewCandidate[];
      readonly pool: readonly PooledFinding[];
    })
  | (ReviewInput & { readonly kind: 'score'; readonly findings: readonly PooledFinding[] })
  | (ReviewRecord & { readonly kind: 'complete' });

/** The persisted review progress while it is replayed. */
export interface ReviewProgress {
  readonly task: ReviewTask;
  readonly runs: readonly number[];
}

/** Review operations the command handlers can call. */
export interface ReviewWorkflow {
  /** Starts a review and returns the first task. */
  start(cwd: string, request: StartInput): ReviewTask;
  /** Reads the current task without advancing the review. */
  next(cwd: string, request: NextRequest): ReviewTask;
  /** Accepts a response and returns the next task. */
  submit(cwd: string, request: SubmitInput): ReviewTask;
  /** Files the completed review and returns the saved path and ranked findings. */
  file(cwd: string, request: FileInput, author: string): FiledReview;
}

/** The journal stores validated events with create-only writes. */
export interface ReviewJournal {
  /** Reads JSON for an input or response. */
  readInput(path: string): unknown;
  /** Creates a new journal at path. */
  create(path: string, input: ReviewInput): void;
  /** Reads the root task and the sequentially committed results. */
  read(path: string): { readonly input: ReviewInput; readonly results: readonly unknown[] };
  /** Appends one result at its expected index, failing on competing writes. */
  append(path: string, index: number, response: unknown): void;
}

/** Source capture and checking for stable review inputs. */
export interface ReviewSource {
  /** Returns the pinned commit, and the working-tree digest when requested. */
  capture(root: string, workingTree: boolean): Pick<ReviewInput, 'commit' | 'snapshot'>;
  /** Verifies a requested working tree still agrees with its pinned digest. */
  verify(input: ReviewInput): void;
}

/** The checkout and records capabilities a review needs. */
export interface ReviewRequirements {
  readonly checkoutRegistry: RepositoryRegistryResource;
  readonly checkoutFiles: CheckoutFilesResource;
  readonly recordsCatalog: RecordsCatalog;
  readonly reviewTemplates: ReviewTemplates;
}

/**
 * A `review start` call's input: the journal to create, and the review request, either in the
 * file at `request`, as the command line gives it, or as the JSON value `requested`, as a
 * workflow builds it.
 */
export type StartInput =
  | { readonly state: string; readonly request: string }
  | { readonly state: string; readonly requested: unknown };
/** A `review next` call's input: the journal to read. */
export type NextInput = Omit<NextRequest, 'kind'>;
/**
 * A `review submit` call's input: the journal, and the result, either in the file at
 * `responseFile`, as the command line gives it, or as the JSON value `response`, as a workflow
 * or another SDK caller holds it.
 */
export type SubmitInput =
  | { readonly state: string; readonly responseFile: string }
  | { readonly state: string; readonly response: unknown };
/** A `review file` call's input: the journal and the record's title, topics and summary. */
export type FileInput = Omit<FileRequest, 'kind'> & {
  /** The runs and scored findings, when a workflow ran the review itself over a journal it only started. */
  readonly completed?:
    { readonly runs: readonly number[]; readonly findings: ReviewRecord['findings'] } | undefined;
};
/** What `review file` answers: the saved record's path and its findings by descending impact. */
export interface FiledReview {
  readonly path: string;
  readonly findings: ReviewRecord['findings'];
}

/** The leaves of the review group, by command path. */
export interface ReviewLeaves {
  readonly 'burokrat review start': {
    readonly request: StartRequest;
    readonly input: StartInput;
    readonly output: ReviewTask;
  };
  readonly 'burokrat review next': {
    readonly request: NextRequest;
    readonly input: NextInput;
    readonly output: ReviewTask;
  };
  readonly 'burokrat review submit': {
    readonly request: SubmitRequest;
    readonly input: SubmitInput;
    readonly output: ReviewTask;
  };
  readonly 'burokrat review file': {
    readonly request: FileRequest;
    readonly input: FileInput;
    readonly output: FiledReview;
  };
}

/** The commands of the review group, as the command line runs them. */
export type ReviewCommands = Commands<ReviewLeaves>;

/** What the review module exports: the services of its leaves, by command path. */
export interface ReviewExports {
  readonly burokratReviewServices: Services<ReviewLeaves>;
}
