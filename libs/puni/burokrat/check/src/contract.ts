import type { Services } from '@puni-monorepo/shared-service';
import type { CommandCatalog, Commands, ProgramSource } from '@puni-monorepo/shared-command';
import type {
  CheckoutFilesResource,
  LatestRules,
  ProjectScopeResource,
  ProjectSource,
  RepositoryRegistryResource,
  RepositoryType,
  SourceReader,
} from '@puni-monorepo/shared-checkout';
import type { Finding } from '@puni-monorepo/shared-failures';
import type { RecordsCatalog, RecordsCheck } from '@puni-monorepo/shared-records';

/**
 * A parsed `check` request: the repository type to judge, and at most one choice of what in it to
 * judge: one project, only the references crossing projects, only the staged files, or what the
 * commits of a range `<base>..<head>` add.
 */
export interface CheckRequest {
  readonly kind: 'burokrat check';
  readonly repo?: RepositoryType | undefined;
  readonly project?: string | undefined;
  readonly crossProjectLinks?: boolean | undefined;
  readonly staged?: boolean | undefined;
  readonly commits?: string | undefined;
  /** Whether the `commits` range is merged history, which is never rewritten. */
  readonly merged?: boolean | undefined;
}

/** A `check` call's input: the request's choices of what to judge. */
export type CheckInput = Omit<CheckRequest, 'kind'>;

/** The rules a check left unapplied: the repository's pin, and the ids of the later rules. */
export interface NewerRules {
  readonly pin: number;
  readonly ids: readonly string[];
}

/**
 * What one check found: a summary naming what was judged, every finding sorted, and the rules of
 * the run that the repository's pin does not reach yet, when there are any.
 */
export interface CheckVerdict {
  readonly summary: string;
  readonly findings: readonly Finding[];
  readonly newer?: NewerRules | undefined;
}

/** The capability "judge a repository". */
export interface RepositoryCheck {
  /**
   * Judges the repository a `check` request names, starting the search for `puni.json` at
   * `cwd`. A defect of the repository's own inputs is one finding; a git that cannot list the
   * checkout is the one `repository.git` finding at `.`.
   *
   * @throws FileUnreadable when a file the check needs exists but cannot be read.
   * @throws SourceReaderBroken when a source reader cannot read at all, as without its compiler.
   * @throws SourceReadingFailed when a source reader fails on a file, a defect of puni.
   * @throws RulesPinAhead when `puni.json` pins a rules epoch later than the latest of the rules.
   * @throws ProjectUnknown when `project` names no project.
   * @throws ProjectScopeRefused when `project` or `crossProjectLinks` is given for a repository
   *   other than `system-state`.
   * @throws ScopeOptionsConflict when more than one of `project`, `crossProjectLinks`, `staged`
   *   and `commits` is given.
   * @throws CommitRangeRefused when `commits` is not `<base>..<head>`.
   * @throws MergedNeedsCommits when `merged` is given without `commits`.
   * @throws RevisionUnknown when an end of `commits` names no commit.
   */
  check(request: CheckInput, cwd: string): CheckVerdict;
}

/** What the check module needs from its host. */
export interface CheckRequirements {
  readonly checkoutRegistry: RepositoryRegistryResource;
  readonly checkoutFiles: CheckoutFilesResource;
  readonly checkoutProjectScope: ProjectScopeResource;
  readonly projectSources: readonly ProjectSource[];
  /** The source readers, one per extension, that doc references into source files are read with. */
  readonly sourceReaders: readonly SourceReader[];
  readonly recordsCatalog: RecordsCatalog;
  readonly commandCatalog: CommandCatalog;
  readonly programSource: ProgramSource;
  /** How the working tree's workflow modules are read, unrun, for the `workflows.valid` rule. */
  readonly workflowModules: { declared(path: string): unknown };
}

/** The leaves of the check group, by command path. */
export interface CheckLeaves {
  readonly 'burokrat check': {
    readonly request: CheckRequest;
    readonly input: CheckInput;
    readonly output: CheckVerdict;
  };
}

/** The commands of the check group, as the command line runs them. */
export type CheckCommands = Commands<CheckLeaves>;

/** What the check module exports: its leaves' services by command path, and what groups judge by. */
export interface CheckExports {
  readonly burokratCheckServices: Services<CheckLeaves>;
  /** The judgement `puni burokrat repo upgrade` raises a repository's pin by. */
  readonly latestRules: LatestRules;
  /** The check `puni burokrat record` judges a candidate by. */
  readonly recordsCheck: RecordsCheck;
}
