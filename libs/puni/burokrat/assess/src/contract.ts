import type { PuniRepositoryRegistryResource } from '@puni-monorepo/shared-checkout';
import type {
  PuniReviewTemplateReference,
  PuniReviewTemplates,
} from '@puni-monorepo/shared-records';
import type { PuniCallStop, PuniServiceTable } from '@puni-monorepo/shared-service';
import type { PuniCommandBindingTable } from '@puni-monorepo/shared-command';

export interface PuniAssessOutcomesRequest {
  readonly kind: 'burokrat assess outcomes';
  readonly since: string;
  readonly until: string;
  readonly rateCard?: string | undefined;
  readonly claudeProjects: readonly string[];
  readonly codexSessions: readonly string[];
  /** Run stores, the `--state` files of `puni workflow run`, whose runs are counted as started. */
  readonly runStores?: readonly string[];
  readonly json: boolean;
}

/** `since` included, `until` excluded, both ISO instants in UTC. */
export interface PuniUsagePeriod {
  readonly since: string;
  readonly until: string;
}

export type PuniUsageCategory =
  'input' | 'cacheWrite' | 'cacheWriteExtended' | 'cacheRead' | 'output';

export type PuniUsageTokens = Readonly<Record<PuniUsageCategory, number>>;

export type PuniAgentHarness = 'claude-code' | 'codex';

/** An absolute file path and a 1-based line. */
export interface PuniHarnessLogLocation {
  readonly path: string;
  readonly line: number;
}

export interface PuniUsageRow {
  readonly harness: PuniAgentHarness;
  readonly sessionId: string;
  readonly model: string;
  readonly instant: string;
  readonly branch: string | null;
  readonly tokens: PuniUsageTokens;
  readonly source: PuniHarnessLogLocation;
}

export interface PuniSessionReferences {
  readonly harness: PuniAgentHarness;
  readonly sessionId: string;
  readonly pullRequests: readonly number[];
}

/** How often PUNI's route hook added its directive in sessions at `root`, over the period. */
export interface PuniHookFiring {
  readonly harness: PuniAgentHarness;
  /** The working directory the harness logged for the session. */
  readonly root: string;
  readonly firings: number;
}

export interface PuniHarnessUsage {
  /** Oldest first; rows of only zeros are left out. */
  readonly rows: readonly PuniUsageRow[];
  /** By harness, then root. */
  readonly hookFirings: readonly PuniHookFiring[];
  readonly sessions: readonly PuniSessionReferences[];
  /** A live session leaves a line torn while it writes. */
  readonly unreadableLines: readonly PuniHarnessLogLocation[];
}

export interface PuniHarnessLogSources {
  readonly claudeProjects: readonly string[];
  readonly codexSessions: readonly string[];
}

/** In the card's currency per million tokens of each category. */
export interface PuniModelPrices {
  readonly input: number;
  readonly cacheWrite: number;
  /** An hour-long cache write's price, where the provider sells one. */
  readonly cacheWriteExtended?: number | undefined;
  readonly cacheRead: number;
  readonly output: number;
}

export interface PuniRateCardEntry {
  readonly provider: string;
  readonly model: string;
  readonly prices: PuniModelPrices;
  readonly source: string;
  /** `YYYY-MM-DD`. */
  readonly accessedAt: string;
}

/** Each model listed once. */
export interface PuniRateCard {
  readonly currency: string;
  readonly entries: readonly PuniRateCardEntry[];
}

export interface PuniLoadedRateCard {
  readonly card: PuniRateCard;
  readonly source: string;
}

export interface PuniAcceptedOutcome {
  readonly mergeHash: string;
  readonly mergedAt: string;
  readonly subject: string;
  readonly pullRequest: number | null;
  readonly headBranch: string | null;
  readonly nestedPullRequests: readonly number[];
  readonly memberBranches: readonly string[];
}

export type PuniRemainderReason =
  'ambiguous-references' | 'no-branch' | 'on-default-branch' | 'branch-not-accepted';

/** A row is never priced at a default. */
export type PuniUnpricedReason = 'unknown-model' | 'missing-category';

export interface PuniUnpricedUsage {
  readonly harness: PuniAgentHarness;
  readonly model: string;
  readonly reason: PuniUnpricedReason;
  readonly rows: number;
  readonly tokens: PuniUsageTokens;
}

/** Its cost is `null` when any of its rows is unpriced. */
export interface PuniModelUsage {
  readonly harness: PuniAgentHarness;
  readonly model: string;
  readonly rows: number;
  readonly tokens: PuniUsageTokens;
  readonly micros: number | null;
}

export interface PuniOutcomeCharge extends PuniAcceptedOutcome {
  readonly micros: number;
  readonly rows: number;
  readonly sessions: readonly string[];
  readonly models: readonly string[];
  readonly rules: Readonly<Record<'pull-request-reference' | 'branch', number>>;
}

/** Which evidence linked a delivery to its run, in the order the rules are tried: a `Puni-Run` trailer first. */
export type PuniDeliveryEvidence =
  'run-trailer' | 'report-lists-commit' | 'report-lists-brought-commit' | 'record-run-link';

/** The run a delivery is linked to, or why it is unlinked: the first rule that finds evidence decides. */
export type PuniDeliveryLink =
  | {
      readonly kind: 'linked';
      readonly run: string;
      readonly workflow: string;
      readonly evidence: PuniDeliveryEvidence;
      /** The records, by path in the records repository, that name the run. */
      readonly records: readonly string[];
    }
  /** A merge of `puni/leaves/<key>/<number>` that no filed build report names. */
  | {
      readonly kind: 'unlinked';
      readonly reason: 'leaf-without-report';
      readonly leaf: { readonly key: string; readonly number: string };
    }
  | { readonly kind: 'unlinked'; readonly reason: 'ambiguous'; readonly runs: readonly string[] }
  /** A `Puni-Run` trailer names runs no record filed at the records tip holds, whatever a run store holds. */
  | {
      readonly kind: 'unlinked';
      readonly reason: 'trailer-run-unfiled';
      readonly runs: readonly string[];
    }
  | { readonly kind: 'unlinked'; readonly reason: 'no-run-evidence' };

/** A first-parent commit of a fetched `origin/main`: a merge, a squash merge or a direct commit alike. */
export interface PuniDelivery {
  /** `<owner>/<name>`. */
  readonly repository: string;
  readonly commit: string;
  readonly parents: readonly string[];
  readonly committedAt: string;
  readonly subject: string;
  readonly link: PuniDeliveryLink;
}

export interface PuniDeliveryCount {
  readonly repository: string;
  /** The full hash `refs/remotes/origin/main` named when read, once for the whole report. */
  readonly tip: string;
  readonly delivered: number;
  readonly linked: number;
  readonly unlinked: number;
  /** Linked deliveries by the workflow of their run. */
  readonly workflows: Readonly<Record<string, number>>;
}

/**
 * Drawn from each repository's fetched `origin/main` and the records committed at the records tip
 * alone, so any machine that fetched the same tips gives the same.
 */
interface PuniLinkedDeliveries {
  /** State first, then records. */
  readonly counts: readonly PuniDeliveryCount[];
  /** State first, then records, each oldest first. */
  readonly rows: readonly PuniDelivery[];
}

/** Where a run's start was read; no other place names one. */
export type PuniRunStartSource =
  /** A run store given with `--run-store`, which only the machine that ran the run has. */
  | { readonly kind: 'run-store'; readonly path: string }
  /** The run link of a record filed at the records tip. */
  | { readonly kind: 'record-run-link'; readonly record: string }
  /** A `Puni-Run-Started` line in the `cited` result of a leaf of a build report filed at the records tip. */
  | { readonly kind: 'build-report-citation'; readonly record: string; readonly leaf: string };

/** What one source says of a run. */
export interface PuniRunStartClaim {
  readonly source: PuniRunStartSource;
  readonly workflow: string;
  readonly startedAt: string;
}

/** A run every source names with one workflow and one start. */
export interface PuniStartedRun {
  readonly run: string;
  readonly workflow: string;
  readonly startedAt: string;
  readonly sources: readonly PuniRunStartSource[];
}

/** A run its sources name with different workflows or starts, each claim kept until the records are reconciled. */
export interface PuniConflictingRun {
  readonly run: string;
  readonly claims: readonly PuniRunStartClaim[];
}

/** Runs counted once each, whatever order their sources are read in. */
export interface PuniRunsStarted {
  /** Agreed runs started in the period, by id. */
  readonly runs: readonly PuniStartedRun[];
  /** The agreed runs of {@link runs} by workflow; a conflicting run is in none. */
  readonly workflows: Readonly<Record<string, number>>;
  /** Runs one of whose claims starts in the period, by id. */
  readonly conflicting: readonly PuniConflictingRun[];
  /** The run stores read; none when none was given. */
  readonly stores: readonly string[];
}

/** A run linked to at least one delivery row of the period. */
export interface PuniDeliveringRun {
  readonly run: string;
  readonly workflow: string;
  readonly deliveries: number;
}

export interface PuniRunsDelivered {
  /** By id. */
  readonly runs: readonly PuniDeliveringRun[];
  readonly workflows: Readonly<Record<string, number>>;
}

/** PUNI's route hook output a harness logged, by root; `not-observed` where its logs record none. */
export type PuniHookFirings =
  | {
      readonly harness: PuniAgentHarness;
      readonly kind: 'observed';
      readonly roots: readonly Omit<PuniHookFiring, 'harness'>[];
    }
  | { readonly harness: PuniAgentHarness; readonly kind: 'not-observed' };

/** A count and where it was read. */
interface PuniObservedCount<Source extends string> {
  readonly count: number;
  readonly source: Source;
}

/**
 * Leaf outcomes as observed. Merged leaves are those of filed build reports whose run delivered in
 * the period; refused attempts and stopped leaves are read from the `leaves.json` journal of each
 * build run started in the period, which only a run store names: a build whose journal cannot be read
 * is listed, so missing coverage never reads as zero.
 */
export interface PuniLeafOutcomes {
  readonly merged: PuniObservedCount<'filed-build-reports'>;
  /** Refused attempts the journals establish; a leaf in `indeterminateRefusals` adds none. */
  readonly refusedAttempts: PuniObservedCount<'leaf-journals'>;
  /** Leaves a journal holds as failed at their tries, the runner's terminal condition. */
  readonly stoppedLeaves: PuniObservedCount<'leaf-journals'>;
  /**
   * Leaves whose journal stores the retry limit, which an owner stop writes with or without the
   * attempts behind it, so their exact refusal count is unknown; by build run and leaf.
   */
  readonly indeterminateRefusals: readonly { readonly run: string; readonly leaf: string }[];
  /** The journals read, by build run. */
  readonly journals: readonly { readonly run: string; readonly path: string }[];
  /** Build runs started in the period whose journal no run store names or none can read. */
  readonly absentJournals: readonly string[];
}

/** Counts and observed outcomes only: no field gives value, savings or attribution. */
export interface PuniDeliveries extends PuniLinkedDeliveries {
  readonly hookFirings: readonly PuniHookFirings[];
  readonly runsStarted: PuniRunsStarted;
  readonly runsDelivered: PuniRunsDelivered;
  readonly leafOutcomes: PuniLeafOutcomes;
}

/** A checkout whose fetched `origin/main` holds the changes delivered to its repository's `main`. */
export interface PuniDeliveringRepository {
  /** Which of the pair it is, named when its checkout is refused. */
  readonly kind: 'state' | 'records';
  readonly root: string;
  /** `<owner>/<name>`. */
  readonly repository: string;
}

/** Usage costs use millionths of the card's currency. Delivery counts use the fetched repository tips. */
export interface PuniOutcomeBreakdown {
  readonly period: PuniUsagePeriod;
  /** `<owner>/<name>`. */
  readonly repository: string;
  readonly rateCard: string;
  readonly currency: string;
  readonly acceptedOutcomes: number;
  readonly pricedMicros: number;
  readonly attributedMicros: number;
  /** Four decimals; `null` when nothing was priced. */
  readonly coverage: number | null;
  readonly microsPerOutcome: number | null;
  readonly remainderMicros: Readonly<Record<PuniRemainderReason, number>>;
  readonly unpriced: readonly PuniUnpricedUsage[];
  readonly models: readonly PuniModelUsage[];
  readonly outcomes: readonly PuniOutcomeCharge[];
  readonly rows: number;
  readonly unreadableLines: readonly PuniHarnessLogLocation[];
  readonly deliveries: PuniDeliveries;
}

export interface PuniHarnessLogsResource {
  readonly defaultSources: PuniHarnessLogSources;
  read(
    sources: PuniHarnessLogSources,
    period: PuniUsagePeriod,
    repositorySlug: string,
  ): PuniHarnessUsage;
}

export interface PuniRateCardResource {
  load(path: string | undefined): PuniLoadedRateCard;
}

export interface PuniAcceptedOutcomesResource {
  list(root: string, period: PuniUsagePeriod): readonly PuniAcceptedOutcome[];
}

/** A leaf of a build report filed at the records tip. */
interface PuniFiledLeaf {
  readonly run: string;
  readonly record: string;
  readonly leaf: string;
}

/** What the records filed at the records tip say of runs. */
export interface PuniFiledRuns {
  /** Each record's run link that names a start. */
  readonly starts: readonly (PuniRunStartClaim & { readonly run: string })[];
  /** The `Puni-Run-Started` lines of filed build reports. */
  readonly citations: readonly (PuniRunStartClaim & { readonly run: string })[];
  /**
   * The leaves of filed build reports that list a delivered commit. A leaf that only cites, an
   * operation, is no merge; its `Puni-Run-Started` lines stay in `citations`.
   */
  readonly mergedLeaves: readonly PuniFiledLeaf[];
}

export interface PuniDeliveriesReading extends PuniLinkedDeliveries {
  readonly filed: PuniFiledRuns;
}

export interface PuniDeliveriesResource {
  /**
   * Refuses a shallow or partial checkout before reading anything, then reads each fetched
   * `origin/main` and the records committed at the records tip. It never fetches; local commits,
   * local `main` and uncommitted records change nothing.
   */
  list(
    state: PuniDeliveringRepository,
    records: PuniDeliveringRepository,
    period: PuniUsagePeriod,
  ): PuniDeliveriesReading;
}

/** A run a run store holds, with the leaf journal a build run keeps. */
export interface PuniStoredRun {
  readonly run: string;
  readonly workflow: string;
  readonly startedAt: string;
  readonly store: string;
  /** The `leaves.json` the run's `journal` input names, resolved from its workspace. */
  readonly leafJournal?: string | undefined;
}

export interface PuniStoredRunsResource {
  /** @throws PuniRunStoreUnreadable naming a store that is absent or does not open. */
  read(paths: readonly string[]): Promise<readonly PuniStoredRun[]>;
}

export interface PuniLeafJournalReading {
  /** Refusals the journal establishes: failure counts below the leaf's tries. */
  readonly refusedAttempts: number;
  /** Leaves held `failed` at their tries, which the runner starts no more. */
  readonly stoppedLeaves: number;
  /** Leaves whose stored count is at their tries, which an owner stop writes whatever ran. */
  readonly indeterminateLeaves: readonly string[];
}

export interface PuniLeafJournalsResource {
  /** `undefined` when nothing is at `path`. @throws PuniLeafJournalUnreadable when it does not read. */
  read(path: string): PuniLeafJournalReading | undefined;
}

type PuniOutcomeCostAssessment =
  { readonly kind: 'assessed'; readonly breakdown: PuniOutcomeBreakdown } | PuniCallStop;

/** Assesses a period; asynchronous, as the run stores it is given open so. */
export interface PuniOutcomeCostAssessor {
  assess(cwd: string, request: PuniAssessOutcomesInput): Promise<PuniOutcomeCostAssessment>;
}

export interface PuniAssessRequirements {
  readonly reviewTemplates: PuniReviewTemplates;
  readonly checkoutRegistry: PuniRepositoryRegistryResource;
}

interface PuniAssessTemplatesRequest {
  readonly kind: 'burokrat assess templates';
  readonly json: boolean;
}

type PuniAssessOutcomesInput = Omit<PuniAssessOutcomesRequest, 'kind' | 'json' | 'runStores'> & {
  readonly runStores: readonly string[];
};

type PuniAssessTemplatesInput = Readonly<Record<string, never>>;

export interface PuniAssessCommandSignatures {
  readonly 'burokrat assess templates': {
    readonly request: PuniAssessTemplatesRequest;
    readonly input: PuniAssessTemplatesInput;
    readonly output: readonly PuniReviewTemplateReference[];
  };
  readonly 'burokrat assess outcomes': {
    readonly request: PuniAssessOutcomesRequest;
    readonly input: PuniAssessOutcomesInput;
    readonly output: PuniOutcomeBreakdown;
  };
}

export type PuniAssessCommandBindings = PuniCommandBindingTable<PuniAssessCommandSignatures>;

export interface PuniAssessExports {
  readonly burokratAssessServices: PuniServiceTable<PuniAssessCommandSignatures>;
}
