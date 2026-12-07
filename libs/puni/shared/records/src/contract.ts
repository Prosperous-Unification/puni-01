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

/** A regular file directly inside a directory of records, by repository path, with the kind it holds. */
export interface PuniRecordFile {
  readonly path: string;
  readonly kind: PuniRecordKind;
  /** What other records know it by: its path in its kind directory, whatever its status. */
  readonly name: string;
}

/** What a new record holds before it is filed. */
export interface PuniRecordDraft {
  readonly kind: PuniRecordKind;
  readonly title: string;
  /** The day it is dated, `YYYY-MM-DD`; today in UTC, read from the clock, when not given. */
  readonly date?: string | undefined;
  /** What is added to the slug, after a hyphen, when a file already has the record's path. */
  readonly suffix?: string | undefined;
  /** Comma-separated topics. */
  readonly topics: string;
  readonly summary: string;
  /** The system-state commit the record was written against. */
  readonly commit: string;
  /** Markdown body supplied directly. */
  readonly body?: string | undefined;
  /**
   * The absolute path of the file holding the body; without one the body is `# <title>`, then a
   * `## <heading>` for each of `sections`, each section empty.
   */
  readonly bodyFile?: string | undefined;
  /** The headings of the empty sections a body made without a body file holds. */
  readonly sections?: readonly string[] | undefined;
  /** The rules epoch the repository pins. */
  readonly rules: number;
  /** Its status from `recordStatusEpoch`, that of `firstStatuses` when not given; before it a record has none. */
  readonly status?: PuniRecordStatus | undefined;
  /** When it was made, from `recordStatusEpoch`, in place of its `date`; now when not given. */
  readonly createdAt?: Date | undefined;
  /** Who files the record, as `authorOf` says; it is needed from `recordStatusEpoch`. */
  readonly author?: string | undefined;
  /**
   * The name or path of the record this one replaces, or from
   * `supersedesListEpoch` of several, comma-separated and all of this record's kind. The new record
   * names them in `supersedes`, and each gains `superseded-by` naming the new record, its other
   * bytes kept.
   */
  readonly supersedes?: string | undefined;
}

/** The records of a records repository. */
export interface PuniRecordsCatalog {
  /**
   * Every visible record file of `files`, sorted by path; a tracked record deleted from the
   * working tree is none.
   *
   * @throws PuniCheckoutUnlistable when git cannot list the checkout.
   */
  list(files: PuniCheckoutFiles): readonly PuniRecordFile[];
  /** The parsed front matter of the record at `path`. */
  readFrontMatter(files: PuniCheckoutFiles, path: string): PuniFrontMatter;
  /**
   * Files `draft` in the records checkout `files` as `<kind directory>/<date>-<slug>.md`, its
   * `suffix` added when that path is taken, and returns the path; the slug is the trimmed title lower-cased, each run of anything but ASCII
   * letters and digits one hyphen, hyphens trimmed. The file opens with the front matter the
   * records rules require, each value trimmed and judged by them, then the body. Nothing is
   * committed.
   *
   * Two filings never both succeed in superseding one record. The new record is written before its
   * backlinks, so one that fails on the way leaves a record the records check reports; the same
   * filing again, on the same day, finishes it. One refused before its first backlink leaves nothing.
   * A predecessor someone changed since it was read is refused, not overwritten, unless the change
   * lands in the instant between that comparison and the write, which nothing can close to a program
   * that does not file records this way.
   *
   * @throws PuniRecordBodyRefused when a structured review's body is invalid, or both body sources are supplied.
   * @throws PuniRecordValueRefused naming the key and its expected form when a value is refused, or
   *   when the rules epoch has no such kind.
   * @throws PuniRecordTitleUnsluggable when the title has no letter or digit.
   * @throws PuniRecordExists when the file already exists, and is not this filing half done.
   * @throws PuniSupersededRecordRefused when a path of `supersedes` is no record file directly inside
   *   a kind directory, one whose front matter does not parse, or one already superseded, when
   *   several are named before `supersedesListEpoch`, when one is repeated, or from that epoch when
   *   one is of another kind; nothing is written. Also when another record says it supersedes one, or
   *   when one changed since it was read.
   * @throws PuniBodyFileMissing when `bodyFile` names nothing.
   * @throws PuniFileUnreadable when `bodyFile` exists but cannot be read.
   */
  file(files: PuniCheckoutFiles, draft: PuniRecordDraft): string;
  /** The record file that `path`, its path or its name, names; `undefined` when there is none. */
  locate(files: PuniCheckoutFiles, path: string): PuniRecordFile | undefined;
  /**
   * Gives the record `change.record`, a path or name, the status `change.status`: moves it to that
   * status's directory, its name kept, and writes its status, the one before, when and by whom. Its
   * body is kept. Nothing is committed. The same move, asked again after it stopped with both
   * copies left, only removes the old copy.
   *
   * @throws PuniRecordStatusRefused when it is no record, its kind has no such status, it holds none, has that one already, it lies
   *   in more than one place, a file has its new path, or another move made a copy meanwhile (its
   *   own copy is then removed).
   */
  changeStatus(
    files: PuniCheckoutFiles,
    change: PuniRecordStatusChangeRequest,
  ): PuniRecordStatusChangeResult;
}

/** A status a record is to have. */
export interface PuniRecordStatusChangeRequest {
  /** The record's path, or its name. */
  readonly record: string;
  readonly status: string;
  /** Who gives it, as `authorOf` says. */
  readonly author: string;
}

/** A record given another status: where it lies now, where it lay, and the status it had. */
export interface PuniRecordStatusChangeResult {
  readonly path: string;
  readonly from: string;
  readonly previous: PuniRecordStatus;
}

/**
 * Judging a records repository wherever its files are, as in a worktree of it, which holds no
 * `puni.json`. The Burokrat check library supplies it, so the groups that need it import none of
 * that library.
 */
export interface PuniRecordsCheck {
  /**
   * The findings of the records rules over the whole records repository whose files are at the
   * absolute directory `root`, sorted as `check` prints them, by the rules epoch the project of the
   * nearest `puni.json` at or above `cwd` pins.
   *
   * @throws PuniRulesPinAhead when that epoch is later than the latest of the rules.
   * @throws PuniCheckoutUnlistable when git cannot list the files, and the checkout's other defects.
   * @throws PuniFileUnreadable when a file the check needs exists but cannot be read.
   */
  judge(cwd: string, root: string): readonly PuniRuleFinding[];
}

/**
 * The records of a records repository as its remote has them, which a checkout may be behind. The
 * Burokrat record library supplies it, so the groups that need it import none of that library.
 */
export interface PuniRemoteRecords {
  /**
   * What `work` answers of the files that the default branch of the remote `origin` of the checkout
   * at `root` holds now, fetched. The files are gone afterwards.
   *
   * @throws PuniServiceCallDefective when git or the remote fails.
   */
  read<Answer>(root: string, work: (files: PuniCheckoutFiles) => Answer): Answer;
}

/** A parsed `<group> add` request filing one record: its title, topics, summary and body file. */
export interface PuniRecordAddRequest<Kind extends string> {
  readonly kind: Kind;
  readonly title: string;
  /** Comma-separated topics. */
  readonly topics: string;
  readonly summary: string;
  /** The file holding the body, relative to the directory the command started from. */
  readonly bodyFile?: string | undefined;
  /** The repository-relative paths of the records the new one replaces, comma-separated. */
  readonly supersedes?: string | undefined;
  /** The status it is filed in. */
  readonly status?: PuniRecordStatus | undefined;
}

/**
 * One `<group> add` command: the request `kind` its parser yields, the {@link PuniRecordShape} it files,
 * and the words its help is made of.
 */
export interface PuniRecordAddCommandDefinition<Kind extends string> extends PuniRecordShape {
  readonly request: Kind;
  /** What the record is called in help: `plan` gives "The plan's title". */
  readonly noun: string;
  /** What the summary says, completing "<what>, on one line, at most 30 words.". */
  readonly summarises: string;
}

/**
 * A `<group> add` call's input: the options of its request, without the `kind` a parser adds, or
 * the `body` itself in place of a body file.
 */
export type PuniRecordAddInput = Omit<PuniRecordAddRequest<string>, 'kind'> & {
  readonly body?: string | undefined;
};

/** What a `<group> add` call answers: the filed record's path relative to the records checkout. */
export interface PuniRecordFiled {
  readonly path: string;
}

/**
 * The service of one `<group> add` command: it files the record its input describes and answers its
 * path; a refusal is thrown as `PuniServiceCallRefused`, a defect as `PuniServiceCallDefective`.
 */
export type PuniRecordAddService = PuniService<PuniRecordAddInput, PuniRecordFiled>;

/** The three types of a `<group> add` command whose request is of kind `Kind`, its command path. */
export interface PuniRecordAddCommandSignature<Kind extends string> extends PuniCommandSignature {
  readonly request: PuniRecordAddRequest<Kind>;
  readonly input: PuniRecordAddInput;
  readonly output: PuniRecordFiled;
}

/** What a new record is, apart from what the command line gives it. */
export interface PuniRecordShape {
  readonly kind: PuniRecordKind;
  /** The headings of the empty sections its body holds when no body file is given. */
  readonly sections: readonly string[];
}

/**
 * What filing a record did: the record's path relative to the records checkout, a `refused`
 * command line, or a `defective` repository, each with its one-line reason; and for a refusal that
 * another title, topics or summary can repair, that.
 */
export type PuniRecordFilingOutcome =
  | { readonly kind: 'filed'; readonly path: string }
  | { readonly kind: 'refused'; readonly reason: string; readonly repair?: 'record-values' }
  | { readonly kind: 'defective'; readonly reason: string };

/** The capability "file a record". */
export interface PuniRecordFiling {
  /**
   * Files a record of `shape` that `input` describes in the records repository found from
   * `cwd`, for `author`, as `authorOf` says.
   */
  file(
    cwd: string,
    shape: PuniRecordShape,
    input: PuniRecordAddInput,
    author: string,
  ): PuniRecordFilingOutcome;
  /**
   * The {@link PuniRecordAddService} of `addCommand`, named `addCommand.request`, its command path: it files the
   * record its input describes from the call's workspace root, where a relative body file is read
   * from too, and answers the filed path; a `refused` filing is thrown as `PuniServiceCallRefused`, a
   * `defective` one as `PuniServiceCallDefective`.
   */
  service(addCommand: PuniRecordAddCommandDefinition<string>): PuniRecordAddService;
}

/** What the records module needs from its host. */
export interface PuniRecordsRequirements {
  readonly clock: PuniClock;
  readonly fileSystem: PuniFileSystem;
  readonly checkoutRegistry: PuniRepositoryRegistryResource;
  readonly checkoutFiles: PuniCheckoutFilesResource;
}

/** What the records module exports. */
export interface PuniRecordsExports {
  readonly recordsCatalog: PuniRecordsCatalog;
  readonly recordFiling: PuniRecordFiling;
  readonly reviewTemplates: PuniReviewTemplates;
}

/** An exact criteria-map version. */
export interface PuniReviewTemplateReference {
  readonly id: string;
  readonly version: string;
}

/** A versioned map whose criterion IDs are stable within that version. */
export interface PuniReviewTemplate extends PuniReviewTemplateReference {
  readonly criteria: readonly PuniReviewCriterion[];
}

/** The id of the stress template, which judges a goal or a plan and never code. */
export const stressTemplateId = 'stress';

/** The criteria maps shipped by PUNI and those in a governed repository. */
export interface PuniReviewTemplates {
  /** Lists available template versions, sorted by ID then numeric version. */
  list(root: string): readonly PuniReviewTemplateReference[];
  /** Loads a named version, or the highest version of an ID when omitted. */
  load(root: string, id: string, version?: string): PuniReviewTemplate;
}
