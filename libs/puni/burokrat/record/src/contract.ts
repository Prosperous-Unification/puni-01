import type {
  PuniCheckoutFilesResource,
  PuniRepositoryRegistryResource,
} from '@puni-monorepo/shared-checkout';
import type { PuniCommandBindingTable } from '@puni-monorepo/shared-command';
import type { PuniRuleFinding } from '@puni-monorepo/shared-failures';
import type {
  PuniInspectionDocument,
  PuniIntentDocument,
  PuniPlanDocument,
  PuniPlanForm2,
  PuniRecordKind,
  PuniRecordRef,
  PuniRecordsCatalog,
  PuniRecordsCheck,
  PuniRecordStatus,
  PuniRecordStatusChangeResult,
  PuniRemoteRecords,
} from '@puni-monorepo/shared-records';
import type { PuniService, PuniServiceTable } from '@puni-monorepo/shared-service';

/** A parsed `record list` request; `json` is how the command line prints. */
export interface PuniRecordListRequest {
  readonly kind: 'burokrat record list';
  readonly recordKind: PuniRecordKind;
  readonly current: boolean;
  readonly json: boolean;
}

/** A `record list` call's input. */
export interface PuniRecordListInput {
  readonly kind: PuniRecordKind;
  /**
   * Whether to leave out records another one supersedes, refusing a link only one of the two names,
   * and records whose data block says its
   * outcome is rejected, abandoned or conflict. Without it every record is listed.
   */
  readonly current?: boolean | undefined;
}

/** One listed record; its repository-relative path is in `ref`. */
export interface PuniListedRecord {
  readonly title: string;
  /** The day it was written, `YYYY-MM-DD`. */
  readonly date: string;
  /** Its name, which a plan keeps whatever its status, and the digest of its body. */
  readonly ref: PuniRecordRef;
  /** Where it lies. */
  readonly path: string;
}

/** What the record module needs from its host, beside `git`. */
export interface PuniRecordRequirements {
  readonly checkoutRegistry: PuniRepositoryRegistryResource;
  readonly checkoutFiles: PuniCheckoutFilesResource;
  readonly recordsCatalog: PuniRecordsCatalog;
  readonly recordsCheck: PuniRecordsCheck;
}

/** A `record status` call's input: a record, by its path or its name, and the status it is to have. */
export interface PuniRecordStatusInput {
  readonly record: string;
  readonly status: PuniRecordStatus;
}

/** A parsed `record status` request. */
export interface PuniRecordStatusRequest extends PuniRecordStatusInput {
  readonly kind: 'burokrat record status';
}

/** The command signatures of the record group, by command path. */
export interface PuniRecordCommandSignatures {
  readonly 'burokrat record status': {
    readonly request: PuniRecordStatusRequest;
    readonly input: PuniRecordStatusInput;
    readonly output: PuniRecordStatusChangeResult;
  };
  readonly 'burokrat record list': {
    readonly request: PuniRecordListRequest;
    readonly input: PuniRecordListInput;
    readonly output: readonly PuniListedRecord[];
  };
}

/** The commands of the record group, as the command line runs them. */
export type PuniRecordCommandBindings = PuniCommandBindingTable<PuniRecordCommandSignatures>;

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

/** The data of a record a planning run files. */
export type PuniPlanningDocument =
  PuniInspectionDocument | PuniIntentDocument | PuniPlanDocument | PuniPlanForm2;

/**
 * What a run files, frozen before its candidate is made. The document gives the record's kind, the
 * run it is of, the records it needs, and the plans an intent claims.
 */
export interface PuniRecordFileInput {
  readonly repository: PuniRecordsRepository;
  /** `YYYY-MM-DD`. */
  readonly date: string;
  /** When the run froze it, as an ISO time; a plan is made then. */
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

/** The records check of a candidate: the findings that block it, and the others. */
export interface PuniCandidateVerdict {
  readonly blocks: readonly PuniRuleFinding[];
  readonly others: readonly PuniRuleFinding[];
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

/** What `record current` takes: the run that asks, and the kind it needs. */
export interface PuniRecordCurrentInput {
  readonly repository: PuniRecordsRepository;
  readonly run: string;
  readonly kind: PuniRecordKind;
}

/** What `record input` takes: the record a run is made from, by its path and kind. */
export interface PuniRunSourceRecordInput {
  readonly repository: PuniRecordsRepository;
  readonly run: string;
  readonly kind: 'inspection' | 'intent';
  readonly path: string;
}

/** A record, and the document its data holds; none where it holds no data. */
export interface PuniHeldRecord {
  readonly ref: PuniRecordRef;
  readonly document?: unknown;
}

/** A record a run can be made from, the document it holds, and the plans it claims. */
export interface PuniRunSourceRecord extends PuniHeldRecord {
  readonly document: unknown;
  readonly claims: readonly PuniHeldRecord[];
}

/** What `record claims` takes: the plans a run claims, and the intents its record would supersede. */
export interface PuniRecordClaimsInput {
  readonly repository: PuniRecordsRepository;
  readonly run: string;
  readonly claims: readonly PuniRecordRef[];
  readonly predecessors: readonly PuniRecordRef[];
}

/** What the services that file a run's record take and answer. Only workflows call them; none is a command. */
export interface PuniRecordWorkflowOperations {
  readonly 'burokrat record current': {
    readonly input: PuniRecordCurrentInput;
    readonly output: readonly PuniListedRecord[];
  };
  readonly 'burokrat record input': {
    readonly input: PuniRunSourceRecordInput;
    readonly output: PuniRunSourceRecord;
  };
  readonly 'burokrat record claims': {
    readonly input: PuniRecordClaimsInput;
    /** Why they cannot be claimed; empty when they can. */
    readonly output: { readonly conflicts: readonly string[] };
  };
  readonly 'burokrat record file': {
    readonly input: PuniRecordFileInput;
    readonly output: PuniRecordCandidate;
  };
  readonly 'burokrat record check': {
    readonly input: PuniRecordCandidate;
    readonly output: PuniCandidateVerdict;
  };
  readonly 'burokrat record publish': {
    readonly input: PuniRecordCandidate;
    readonly output: PuniPublishOutcome;
  };
}

/** The services that file a run's record, by path. */
export type PuniCandidateServices = {
  readonly [Path in keyof PuniRecordWorkflowOperations]: PuniService<
    PuniRecordWorkflowOperations[Path]['input'],
    PuniRecordWorkflowOperations[Path]['output']
  >;
};

/** Git's work on candidates. Every method throws `PuniCandidateGitFailed` when git fails. */
export interface PuniCandidateGitResource {
  /** Fails unless the remote is fetched from, and pushed to, `destination` alone. */
  requireDestination(repository: PuniRecordsRepository): void;
  /** The tip the remote's default branch has now; another default branch than the run's fails. */
  fetchTip(repository: PuniRecordsRepository): string;
  /**
   * A fresh private worktree of `run` at `commit`, in place of any it had: its absolute path. A
   * record whose file there does not hold the bytes of the commit fails.
   */
  open(repository: Pick<PuniRecordsRepository, 'root'>, run: string, commit: string): string;
  /**
   * Commits `paths` in the private worktree `worktree`, running the repository's hooks. A commit that
   * does not hold the bytes those files had, before the hooks and after, or that changes another
   * file, fails.
   */
  commit(worktree: string, paths: readonly string[], message: string): string;
  /** Whether `commit` is exactly one commit on `base`. */
  isNextAfter(repository: PuniRecordsRepository, base: string, commit: string): boolean;
  /** Whether `tip`, as `fetchTip` answered it, is `commit` or reaches it. */
  holds(repository: PuniRecordsRepository, tip: string, commit: string): boolean;
  /** Pushes exactly `commit` in place of exactly `base`; a branch at another commit is left there. */
  push(repository: PuniRecordsRepository, base: string, commit: string): 'pushed' | 'moved';
  /** Removes the private worktree of `run`, if it has one. */
  close(repository: Pick<PuniRecordsRepository, 'root'>, run: string): void;
  /** Fast-forwards the shared checkout to `commit`; one with changes fails. */
  forward(repository: PuniRecordsRepository, commit: string): void;
}

/** What the record module exports: the services of its commands and of candidates, by path, and the records of a remote. */
export interface PuniRecordExports {
  readonly burokratRecordServices: PuniServiceTable<PuniRecordCommandSignatures>;
  readonly burokratCandidateServices: PuniCandidateServices;
  readonly remoteRecords: PuniRemoteRecords;
}
