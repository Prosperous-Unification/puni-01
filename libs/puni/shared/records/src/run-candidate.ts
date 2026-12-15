import type { PuniPlanForm2 } from './plan-form-2';
import type { PuniRecordRef } from './record-ref';

export interface PuniRecordsRepository {
  readonly root: string;
  readonly remote: string;
  readonly branch: string;
  /** As `PuniGitRemoteDestinations` names it: it tells neither the URL nor a credential in it. */
  readonly destination: string;
}

/** A form-2 plan produced when its workflow ends. */
export type PuniPlanningDocument = Exclude<PuniPlanForm2, { readonly outcome: 'draft' }>;

/** `dash/mockups/`, a digest, then segments of letters, digits, `.`, `-` and `_`, none led by a dot. */
const mockupFilePattern = /^dash\/mockups\/[0-9a-f]{64}(?:\/[A-Za-z0-9_-][A-Za-z0-9._-]*)+$/u;

/** The one rule for the name of a mockup's file, so a round and its filing cannot disagree. */
export function isMockupFilePath(path: string): boolean {
  return mockupFilePattern.test(path);
}

/** Frozen by the judge of its last reply, before its candidate is made. */
export interface PuniRunFiling {
  readonly date: string;
  /** An ISO time; a plan is made then. None in a run that froze it before it was kept. */
  readonly at?: string | undefined;
  readonly title: string;
  readonly topics: string;
  readonly summary: string;
  readonly commit: string;
  readonly body: string;
  readonly document: PuniPlanningDocument;
  readonly predecessors: readonly PuniRecordRef[];
  /**
   * Ideas carried out: its filing commit moves them to `040-completed`, unless dead or a conflict.
   */
  readonly completes?: readonly PuniRecordRef[] | undefined;
  /**
   * A mockup's files, each at a path {@link isMockupFilePath} accepts, committed with the record
   * where they are named; the records check judges them. A dead or conflicting plan files none.
   */
  readonly files?: readonly { readonly path: string; readonly text: string }[] | undefined;
}

export interface PuniRecordFileInput extends PuniRunFiling {
  readonly repository: PuniRecordsRepository;
}

/** Plain JSON, so a run can keep it. */
export interface PuniRecordCandidate {
  /** `conflict` when the record was filed as one, superseding nothing. */
  readonly outcome: 'filed' | 'conflict';
  readonly conflicts: readonly string[];
  readonly repository: PuniRecordsRepository;
  readonly run: string;
  /** The remote's tip it was made on; the commit itself when the remote already had the record. */
  readonly base: string;
  readonly commit: string;
  readonly record: PuniRecordRef;
  readonly path?: string | undefined;
  readonly predecessors: readonly string[];
  readonly inputs: readonly string[];
}

/** `moved`: the remote has other commits, so it must be filed again. */
export type PuniPublishOutcome =
  | { readonly kind: 'moved' }
  | {
      readonly kind: 'published';
      readonly commit: string;
      readonly branch: string;
      readonly checkout: 'forwarded' | 'kept';
      readonly notes: readonly string[];
    };
