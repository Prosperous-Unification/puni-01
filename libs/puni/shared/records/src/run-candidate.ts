import type { PuniInspectionDocument } from './inspection-document';
import type { PuniIntentDocument } from './intent-document';
import type { PuniPlanDocument } from './plan-document';
import type { PuniPlanForm2 } from './plan-form-2';
import type { PuniRecordRef } from './record-ref';

/** The records repository a run works for, as it was when the run started. */
export interface PuniRecordsRepository {
  /** The absolute directory of the shared checkout. */
  readonly root: string;
  /** The name of the configured remote that is pushed to. */
  readonly remote: string;
  /** That remote's default branch. */
  readonly branch: string;
  /**
   * The one place that remote is fetched from and pushed to, as `PuniGitRemoteDestinations` names it:
   * it tells neither the URL nor a credential in it.
   */
  readonly destination: string;
}

/** The data of a record a planning run files: an inspection, an intent, or a plan of form 1 or 2. */
export type PuniPlanningDocument =
  PuniInspectionDocument | PuniIntentDocument | PuniPlanDocument | PuniPlanForm2;

/**
 * What a run files, frozen by the judge of its last reply, before its candidate is made. The
 * document gives the record's kind, the run it is of, the records it needs, and the plans an
 * intent claims.
 */
export interface PuniRunFiling {
  /** `YYYY-MM-DD`. */
  readonly date: string;
  /** When the run froze it, as an ISO time; a plan is made then. None in a run that froze it before it was kept. */
  readonly at?: string | undefined;
  readonly title: string;
  /** Comma-separated topics. */
  readonly topics: string;
  readonly summary: string;
  /** The system-state commit the record was written against. */
  readonly commit: string;
  /** The Markdown body before the data block. */
  readonly body: string;
  readonly document: PuniPlanningDocument;
  /** The records it supersedes; for an inspection or a plan, those its document says. */
  readonly predecessors: readonly PuniRecordRef[];
}

/** What filing a run's record takes: what the run files, and the records repository it goes to. */
export interface PuniRecordFileInput extends PuniRunFiling {
  readonly repository: PuniRecordsRepository;
}

/** A commit that files one record, to be checked and pushed. Plain JSON, so a run can keep it. */
export interface PuniRecordCandidate {
  /** `conflict` when the record was filed as one, superseding nothing. */
  readonly outcome: 'filed' | 'conflict';
  /** What made filing it a conflict; empty when nothing did. */
  readonly conflicts: readonly string[];
  readonly repository: PuniRecordsRepository;
  /** The id of the run that filed it. */
  readonly run: string;
  /** The remote's tip it was made on; the commit itself when the remote already had the record. */
  readonly base: string;
  readonly commit: string;
  readonly record: PuniRecordRef;
  /** Where the record lies; none in a candidate made before it was kept. */
  readonly path?: string | undefined;
  /** The paths of the records it supersedes. */
  readonly predecessors: readonly string[];
  /** The paths of the records it was made from; none when it never came into force. */
  readonly inputs: readonly string[];
}

/**
 * A candidate the remote holds, or `moved`: the remote has other commits, so it must be filed again.
 * `checkout` says whether the shared checkout was fast-forwarded, and `notes` what is left to do.
 */
export type PuniPublishOutcome =
  | { readonly kind: 'moved' }
  | {
      readonly kind: 'published';
      readonly commit: string;
      readonly branch: string;
      readonly checkout: 'forwarded' | 'kept';
      readonly notes: readonly string[];
    };
