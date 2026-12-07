import type { PuniServiceTable } from '@puni-monorepo/shared-service';
import type {
  PuniCommandCatalog,
  PuniCommandBindingTable,
  PuniProgramBuildFacts,
} from '@puni-monorepo/shared-command';
import type {
  PuniCheckoutFilesResource,
  PuniLatestRules,
  PuniProjectScopeResource,
  PuniProjectSource,
  PuniRepositoryRegistryResource,
  PuniRepositoryType,
  PuniSourceReader,
} from '@puni-monorepo/shared-checkout';
import type { PuniRuleFinding } from '@puni-monorepo/shared-failures';
import type { PuniRecordsCatalog, PuniRecordsCheck } from '@puni-monorepo/shared-records';

/**
 * A parsed `check` request: the repository type to judge, and at most one choice of what in it to
 * judge: one project, only the references crossing projects, only the staged files, or what the
 * commits of a range `<base>..<head>` add.
 */
export interface PuniCheckRequest {
  readonly kind: 'burokrat check';
  readonly repo?: PuniRepositoryType | undefined;
  readonly project?: string | undefined;
  readonly crossProjectLinks?: boolean | undefined;
  readonly staged?: boolean | undefined;
  readonly commits?: string | undefined;
  /** Whether the `commits` range is merged history, which is never rewritten. */
  readonly merged?: boolean | undefined;
}

/** A `check` call's input: the request's choices of what to judge. */
export type PuniCheckInput = Omit<PuniCheckRequest, 'kind'>;

/** The rules a check left unapplied: the repository's pin, and the ids of the later rules. */
export interface PuniNewerRules {
  readonly pin: number;
  readonly ids: readonly string[];
}

/**
 * What one check found: a summary naming what was judged, every finding sorted, and the rules of
 * the run that the repository's pin does not reach yet, when there are any.
 */
export interface PuniCheckVerdict {
  readonly summary: string;
  readonly findings: readonly PuniRuleFinding[];
  readonly newer?: PuniNewerRules | undefined;
}

/** The capability "judge a repository". */
export interface PuniRepositoryChecker {
  /**
   * Judges the repository a `check` request names, starting the search for `puni.json` at
   * `cwd`. A defect of the repository's own inputs is one finding; a git that cannot list the
   * checkout is the one `repository.git` finding at `.`.
   *
   * @throws PuniFileUnreadable when a file the check needs exists but cannot be read.
   * @throws PuniSourceReaderUnusable when a source reader cannot read at all, as without its compiler.
   * @throws PuniSourceReaderFailedOnFile when a source reader fails on a file, a defect of puni.
   * @throws PuniRulesPinAhead when `puni.json` pins a rules epoch later than the latest of the rules.
   * @throws PuniProjectUnknown when `project` names no project.
   * @throws PuniProjectScopeRefused when `project` or `crossProjectLinks` is given for a repository
   *   other than `system-state`.
   * @throws PuniScopeOptionsConflict when more than one of `project`, `crossProjectLinks`, `staged`
   *   and `commits` is given.
   * @throws PuniCommitRangeRefused when `commits` is not `<base>..<head>`.
   * @throws PuniMergedNeedsCommits when `merged` is given without `commits`.
   * @throws PuniRevisionUnknown when an end of `commits` names no commit.
   */
  check(request: PuniCheckInput, cwd: string): PuniCheckVerdict;
}

/** What the check module needs from its host. */
export interface PuniCheckRequirements {
  readonly checkoutRegistry: PuniRepositoryRegistryResource;
  readonly checkoutFiles: PuniCheckoutFilesResource;
  readonly checkoutProjectScope: PuniProjectScopeResource;
  readonly projectSources: readonly PuniProjectSource[];
  /** The source readers, one per extension, that doc references into source files are read with. */
  readonly sourceReaders: readonly PuniSourceReader[];
  readonly recordsCatalog: PuniRecordsCatalog;
  readonly commandCatalog: PuniCommandCatalog;
  readonly programSource: PuniProgramBuildFacts;
  /** How a workflow module's text is read, unrun, for the `workflows.valid` rule. */
  readonly workflowDeclarations: { read(text: string): unknown };
}

/** The command signatures of the check group, by command path. */
export interface PuniCheckCommandSignatures {
  readonly 'burokrat check': {
    readonly request: PuniCheckRequest;
    readonly input: PuniCheckInput;
    readonly output: PuniCheckVerdict;
  };
}

/** The commands of the check group, as the command line runs them. */
export type PuniCheckCommandBindings = PuniCommandBindingTable<PuniCheckCommandSignatures>;

/** What the check module exports: its commands' services by command path, and what groups judge by. */
export interface PuniCheckExports {
  readonly burokratCheckServices: PuniServiceTable<PuniCheckCommandSignatures>;
  /** The judgement `puni burokrat repo upgrade` raises a repository's pin by. */
  readonly latestRules: PuniLatestRules;
  /** The check `puni burokrat record` judges a candidate by. */
  readonly recordsCheck: PuniRecordsCheck;
}
