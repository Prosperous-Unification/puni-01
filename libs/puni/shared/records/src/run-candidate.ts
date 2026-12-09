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
   * The ideas this record carries out: filing it moves each to `040-completed` in the same commit,
   * unless it is filed dead or as a conflict.
   */
  readonly completes?: readonly PuniRecordRef[] | undefined;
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
