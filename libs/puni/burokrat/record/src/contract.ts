import type {
  PuniCheckoutFilesResource,
  PuniRepositoryRegistryResource,
} from '@puni-monorepo/shared-checkout';
import type { PuniCommandBindingTable } from '@puni-monorepo/shared-command';
import type { PuniRuleFinding } from '@puni-monorepo/shared-failures';
import type {
  PuniPublishOutcome,
  PuniRecordCandidate,
  PuniRecordFileInput,
  PuniRecordKind,
  PuniRecordRef,
  PuniRecordsCatalog,
  PuniRecordsCheck,
  PuniRecordStatus,
  PuniRecordStatusChangeResult,
  PuniRecordsRepository,
  PuniRemoteRecords,
} from '@puni-monorepo/shared-records';
import type { PuniServiceTable } from '@puni-monorepo/shared-service';

export interface PuniRecordListRequest {
  readonly kind: 'burokrat record list';
  readonly recordKind: PuniRecordKind;
  readonly current: boolean;
  readonly json: boolean;
}

export interface PuniRecordListInput {
  readonly kind: PuniRecordKind;
  readonly current?: boolean | undefined;
}

export interface PuniListedRecord {
  readonly title: string;
  /** `YYYY-MM-DD`. */
  readonly date: string;
  /** A plan keeps its name whatever its status. */
  readonly ref: PuniRecordRef;
  readonly path: string;
}

export interface PuniRecordRequirements {
  readonly checkoutRegistry: PuniRepositoryRegistryResource;
  readonly checkoutFiles: PuniCheckoutFilesResource;
  readonly recordsCatalog: PuniRecordsCatalog;
  readonly recordsCheck: PuniRecordsCheck;
}

export interface PuniRecordStatusInput {
  readonly record: string;
  readonly status: PuniRecordStatus;
}

export interface PuniRecordStatusRequest extends PuniRecordStatusInput {
  readonly kind: 'burokrat record status';
}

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

export type PuniRecordCommandBindings = PuniCommandBindingTable<PuniRecordCommandSignatures>;

export interface PuniCandidateVerdict {
  readonly blocks: readonly PuniRuleFinding[];
  readonly others: readonly PuniRuleFinding[];
}

export interface PuniRecordCurrentInput {
  readonly repository: PuniRecordsRepository;
  readonly run: string;
  readonly kind: PuniRecordKind;
}

export interface PuniRunSourceRecordInput {
  readonly repository: PuniRecordsRepository;
  readonly run: string;
  readonly kind: 'inspection' | 'intent';
  readonly path: string;
}

export interface PuniHeldRecord {
  readonly ref: PuniRecordRef;
  readonly document?: unknown;
}

export interface PuniRunSourceRecord extends PuniHeldRecord {
  readonly document: unknown;
  readonly claims: readonly PuniHeldRecord[];
}

export interface PuniRecordClaimsInput {
  readonly repository: PuniRecordsRepository;
  readonly run: string;
  readonly claims: readonly PuniRecordRef[];
  readonly predecessors: readonly PuniRecordRef[];
}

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

/** Every method throws `PuniCandidateGitFailed` when git fails. */
export interface PuniCandidateGitResource {
  requireDestination(repository: PuniRecordsRepository): void;
  fetchTip(repository: PuniRecordsRepository): string;
  /** A record whose file there does not hold the bytes of the commit fails. */
  open(repository: Pick<PuniRecordsRepository, 'root'>, run: string, commit: string): string;
  /**
   * Fails when the commit does not hold the bytes the files had before and after the hooks, or
   * changes another file.
   */
  commit(worktree: string, paths: readonly string[], message: string): string;
  isNextAfter(repository: PuniRecordsRepository, base: string, commit: string): boolean;
  holds(repository: PuniRecordsRepository, tip: string, commit: string): boolean;
  /** A branch at another commit is left there. */
  push(repository: PuniRecordsRepository, base: string, commit: string): 'pushed' | 'moved';
  close(repository: Pick<PuniRecordsRepository, 'root'>, run: string): void;
  /** A checkout with changes fails. */
  forward(repository: PuniRecordsRepository, commit: string): void;
}

export interface PuniRecordExports {
  readonly burokratRecordServices: PuniServiceTable<PuniRecordCommandSignatures>;
  readonly burokratCandidateServices: PuniServiceTable<PuniRecordWorkflowOperations>;
  readonly remoteRecords: PuniRemoteRecords;
}
