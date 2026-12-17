import type { PuniCommandSignature, PuniService } from '@puni-monorepo/shared-service';
import type { PuniReviewCriterion } from './review-record';
import type {
  PuniCheckoutFiles,
  PuniCheckoutFilesResource,
  PuniFrontMatter,
  PuniRecordKind,
  PuniRecordStatus,
  PuniRepositoryRegistryResource,
} from '@puni-monorepo/shared-checkout';
import type { PuniRuleFinding } from '@puni-monorepo/shared-failures';
import type { PuniClock, PuniFileSystem } from '@puni-monorepo/shared-ports';

export interface PuniRecordFile {
  readonly path: string;
  readonly kind: PuniRecordKind;
  /** Its path in its kind directory, whatever its status. */
  readonly name: string;
}

export interface PuniRecordDraft {
  readonly kind: PuniRecordKind;
  readonly title: string;
  /** `YYYY-MM-DD`; today in UTC when not given. */
  readonly date?: string | undefined;
  /**
   * Added to the slug after a hyphen only when the plain name is taken; a name taken with it too is
   * `PuniRecordExists`. A `digest` gives one stable name per digest: its first eight characters,
   * then four more at a time while that name is held, up to the whole digest, a name held there
   * being `PuniRecordExists`. It is lowercase hexadecimal of at least eight characters, or refused
   * naming it, whether the plain name is taken or not.
   */
  readonly suffix?: string | { readonly digest: string } | undefined;
  readonly topics: string;
  readonly summary: string;
  readonly commit: string;
  readonly body?: string | undefined;
  /** Without one the body is `# <title>`, then an empty `## <heading>` for each of `sections`. */
  readonly bodyFile?: string | undefined;
  readonly sections?: readonly string[] | undefined;
  /** Generated text a command adds after the body, such as the data block `idea add` writes. */
  readonly appendix?: string | undefined;
  readonly rules: number;
  readonly status?: PuniRecordStatus | undefined;
  readonly createdAt?: Date | undefined;
  readonly author?: string | undefined;
  /** Each superseded record gains `superseded-by` naming the new one, its other bytes kept. */
  readonly supersedes?: string | undefined;
}

export interface PuniRecordsCatalog {
  list(files: PuniCheckoutFiles): readonly PuniRecordFile[];
  readFrontMatter(files: PuniCheckoutFiles, path: string): PuniFrontMatter;
  /**
   * Nothing is committed. The new record is written before its backlinks, so the same filing again
   * finishes one that stopped; a predecessor changed since it was read is refused, not overwritten.
   */
  file(files: PuniCheckoutFiles, draft: PuniRecordDraft): string;
  locate(files: PuniCheckoutFiles, path: string): PuniRecordFile | undefined;
  /** Nothing is committed. The same move asked again after it stopped with both copies left only removes the old copy. */
  changeStatus(
    files: PuniCheckoutFiles,
    change: PuniRecordStatusChangeRequest,
  ): PuniRecordStatusChangeResult;
}

export interface PuniRecordStatusChangeRequest {
  readonly record: string;
  readonly status: string;
  readonly author: string;
}

export interface PuniRecordStatusChangeResult {
  readonly path: string;
  readonly from: string;
  readonly previous: PuniRecordStatus;
}

/** Judges a records snapshot or the commits in a range, using the rules pinned by the caller. */
export interface PuniRecordsCheck {
  judge(
    cwd: string,
    root: string,
    range?: { readonly base: string; readonly head: string },
  ): readonly PuniRuleFinding[];
}

export interface PuniRemoteRecords {
  /** Fetched from the default branch of `origin`; the files are gone afterwards. */
  read<Answer>(root: string, work: (files: PuniCheckoutFiles) => Answer): Answer;
}

export interface PuniRecordAddRequest<Kind extends string> {
  readonly kind: Kind;
  readonly title: string;
  readonly topics: string;
  readonly summary: string;
  /** Relative to the directory the command started from. */
  readonly bodyFile?: string | undefined;
  readonly supersedes?: string | undefined;
  readonly status?: PuniRecordStatus | undefined;
}

export interface PuniRecordAddCommandDefinition<Kind extends string> extends PuniRecordShape {
  readonly request: Kind;
  readonly noun: string;
  /** Completes "<what>, on one line, at most 30 words.". */
  readonly summarises: string;
}

export type PuniRecordAddInput = Omit<PuniRecordAddRequest<string>, 'kind'> & {
  readonly body?: string | undefined;
  readonly appendix?: string | undefined;
};

export interface PuniRecordFiled {
  readonly path: string;
}

type PuniRecordAddService = PuniService<PuniRecordAddInput, PuniRecordFiled>;

export interface PuniRecordAddCommandSignature<Kind extends string> extends PuniCommandSignature {
  readonly request: PuniRecordAddRequest<Kind>;
  readonly input: PuniRecordAddInput;
  readonly output: PuniRecordFiled;
}

interface PuniRecordShape {
  readonly kind: PuniRecordKind;
  readonly sections: readonly string[];
}

type PuniRecordFilingOutcome =
  | { readonly kind: 'filed'; readonly path: string }
  | { readonly kind: 'refused'; readonly reason: string; readonly repair?: 'record-values' }
  | { readonly kind: 'defective'; readonly reason: string; readonly cause?: unknown };

export interface PuniRecordFiling {
  file(
    cwd: string,
    shape: PuniRecordShape,
    input: PuniRecordAddInput,
    author: string,
  ): PuniRecordFilingOutcome;
  /** A relative body file is read from the call's workspace root. */
  service(addCommand: PuniRecordAddCommandDefinition<string>): PuniRecordAddService;
}

export interface PuniRecordsRequirements {
  readonly clock: PuniClock;
  readonly fileSystem: PuniFileSystem;
  readonly checkoutRegistry: PuniRepositoryRegistryResource;
  readonly checkoutFiles: PuniCheckoutFilesResource;
}

export interface PuniReviewTemplateReference {
  readonly id: string;
  readonly version: string;
}

export interface PuniReviewTemplate extends PuniReviewTemplateReference {
  readonly criteria: readonly PuniReviewCriterion[];
}

/** It judges a goal or a plan, never code. */
export const stressTemplateId = 'stress';

export interface PuniReviewTemplates {
  list(root: string): readonly PuniReviewTemplateReference[];
  load(root: string, id: string, version?: string): PuniReviewTemplate;
}
