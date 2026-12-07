import type { PuniRepositoryRegistryResource } from '@puni-monorepo/shared-checkout';
import type {
  PuniReviewTemplateReference,
  PuniReviewTemplates,
} from '@puni-monorepo/shared-records';
import type { PuniServiceTable } from '@puni-monorepo/shared-service';
import type { PuniCommandBindingTable } from '@puni-monorepo/shared-command';

/**
 * A parsed `assess outcomes` request: the period as the command line spelled it, the rate card
 * and log directories when given, and whether to print the whole breakdown as JSON.
 */
export interface PuniAssessOutcomesRequest {
  readonly kind: 'burokrat assess outcomes';
  readonly since: string;
  readonly until: string;
  readonly rateCard?: string | undefined;
  readonly claudeProjects: readonly string[];
  readonly codexSessions: readonly string[];
  readonly json: boolean;
}

/** A period of time: from `since`, included, to `until`, excluded, both ISO instants in UTC. */
export interface PuniUsagePeriod {
  readonly since: string;
  readonly until: string;
}

/** A token category every harness's usage is counted in; a harness without one leaves it zero. */
export type PuniUsageCategory =
  'input' | 'cacheWrite' | 'cacheWriteExtended' | 'cacheRead' | 'output';

/** Token counts by category. */
export type PuniUsageTokens = Readonly<Record<PuniUsageCategory, number>>;

/** The agent harness a usage row was read from. */
export type PuniAgentHarness = 'claude-code' | 'codex';

/** Where a usage row or a skipped line was read: an absolute file path and a 1-based line. */
export interface PuniHarnessLogLocation {
  readonly path: string;
  readonly line: number;
}

/** One measured unit of consumption: one Claude Code request, or one advance of a Codex count. */
export interface PuniUsageRow {
  readonly harness: PuniAgentHarness;
  readonly sessionId: string;
  readonly model: string;
  /** The ISO instant the harness recorded it at. */
  readonly instant: string;
  /** The branch the session worked on; none when the harness recorded none. */
  readonly branch: string | null;
  readonly tokens: PuniUsageTokens;
  readonly source: PuniHarnessLogLocation;
}

/** The pull requests of the assessed repository one session's log links to, ascending. */
export interface PuniSessionReferences {
  readonly harness: PuniAgentHarness;
  readonly sessionId: string;
  readonly pullRequests: readonly number[];
}

/** What the harness logs of a period hold. */
export interface PuniHarnessUsage {
  /** The rows recorded in the period, oldest first; rows of only zeros are left out. */
  readonly rows: readonly PuniUsageRow[];
  readonly sessions: readonly PuniSessionReferences[];
  /** Lines that are not JSON, skipped: a live session leaves a line torn while it writes. */
  readonly unreadableLines: readonly PuniHarnessLogLocation[];
}

/** The directories the harness logs are read from, every one absolute. */
export interface PuniHarnessLogSources {
  readonly claudeProjects: readonly string[];
  readonly codexSessions: readonly string[];
}

/** The prices of one model, in the card's currency per million tokens of each category. */
export interface PuniModelPrices {
  readonly input: number;
  readonly cacheWrite: number;
  /** The price of an hour-long cache write, where the provider sells one. */
  readonly cacheWriteExtended?: number | undefined;
  readonly cacheRead: number;
  readonly output: number;
}

/** One model's entry of a rate card, with where its prices were read and when. */
export interface PuniRateCardEntry {
  readonly provider: string;
  readonly model: string;
  readonly prices: PuniModelPrices;
  readonly source: string;
  /** The day the source was read, `YYYY-MM-DD`. */
  readonly accessedAt: string;
}

/** Per-million-token prices by model; each model listed once. */
export interface PuniRateCard {
  readonly currency: string;
  readonly entries: readonly PuniRateCardEntry[];
}

/** A rate card and where it came from: a path, or `shipped` for the card this library ships. */
export interface PuniLoadedRateCard {
  readonly card: PuniRateCard;
  readonly source: string;
}

/** A first-parent merge into `main`: an outcome the repository accepted. */
export interface PuniAcceptedOutcome {
  readonly mergeHash: string;
  /** The ISO instant it was committed. */
  readonly mergedAt: string;
  readonly subject: string;
  /** The pull request and head branch its subject names; none for a merge naming no pull request. */
  readonly pullRequest: number | null;
  readonly headBranch: string | null;
  /** The pull requests and head branches of merges inside it, as of a plan branch's members. */
  readonly nestedPullRequests: readonly number[];
  readonly memberBranches: readonly string[];
}

/** Why a priced row was charged to no outcome. */
export type PuniRemainderReason =
  'ambiguous-references' | 'no-branch' | 'on-default-branch' | 'branch-not-accepted';

/** Why a row could not be priced; it is never priced at a default. */
export type PuniUnpricedReason = 'unknown-model' | 'missing-category';

/** The rows of one harness and model that could not be priced, and why. */
export interface PuniUnpricedUsage {
  readonly harness: PuniAgentHarness;
  readonly model: string;
  readonly reason: PuniUnpricedReason;
  readonly rows: number;
  readonly tokens: PuniUsageTokens;
}

/** The usage of one harness and model; its cost is `null` when any of its rows is unpriced. */
export interface PuniModelUsage {
  readonly harness: PuniAgentHarness;
  readonly model: string;
  readonly rows: number;
  readonly tokens: PuniUsageTokens;
  readonly micros: number | null;
}

/** One accepted outcome and what was charged to it. */
export interface PuniOutcomeCharge extends PuniAcceptedOutcome {
  readonly micros: number;
  readonly rows: number;
  readonly sessions: readonly string[];
  readonly models: readonly string[];
  /** How many of its rows each attribution rule charged to it. */
  readonly rules: Readonly<Record<'pull-request-reference' | 'branch', number>>;
}

/**
 * What the agent work of a period cost, per accepted outcome. Money is in millionths of the rate
 * card's currency, API-equivalent: what the tokens would cost at the card's prices.
 */
export interface PuniOutcomeBreakdown {
  readonly period: PuniUsagePeriod;
  /** The `<owner>/<name>` of the system-state repository. */
  readonly repository: string;
  readonly rateCard: string;
  readonly currency: string;
  readonly acceptedOutcomes: number;
  readonly pricedMicros: number;
  readonly attributedMicros: number;
  /** The attributed share of the priced cost, four decimals; none when nothing was priced. */
  readonly coverage: number | null;
  /** The priced cost over the accepted outcomes, rounded; none when nothing was accepted. */
  readonly microsPerOutcome: number | null;
  readonly remainderMicros: Readonly<Record<PuniRemainderReason, number>>;
  readonly unpriced: readonly PuniUnpricedUsage[];
  readonly models: readonly PuniModelUsage[];
  readonly outcomes: readonly PuniOutcomeCharge[];
  readonly rows: number;
  readonly unreadableLines: readonly PuniHarnessLogLocation[];
}

/** The harness logs of a machine. */
export interface PuniHarnessLogsResource {
  /** Where the logs are when the command line names no directory: below the home directory. */
  readonly defaultSources: PuniHarnessLogSources;
  /**
   * The usage the logs in `sources` recorded in `period`, with the pull requests of
   * `repositorySlug` each session links to.
   *
   * @throws PuniHarnessLogUnreadable when a directory or file cannot be read.
   * @throws PuniHarnessLogInvalid when a JSON line lacks what usage is read from, or contradicts
   *   another line.
   */
  read(
    sources: PuniHarnessLogSources,
    period: PuniUsagePeriod,
    repositorySlug: string,
  ): PuniHarnessUsage;
}

/** Rate cards. */
export interface PuniRateCardResource {
  /**
   * The rate card at the absolute `path`, or the shipped one when none is given.
   *
   * @throws PuniRateCardUnreadable when the file cannot be read.
   * @throws PuniRateCardInvalid when it is not JSON or not a rate card.
   */
  load(path: string | undefined): PuniLoadedRateCard;
}

/** The outcomes a repository accepted. */
export interface PuniAcceptedOutcomesResource {
  /**
   * The first-parent merges into `main` committed in `period`, oldest first, in the repository
   * whose worktree is `root`.
   *
   * @throws PuniAcceptedOutcomesUnreadable when git cannot list them.
   */
  list(root: string, period: PuniUsagePeriod): readonly PuniAcceptedOutcome[];
}

/**
 * What an assessment came to: the breakdown, a `refused` command line, or `failed` inputs, each
 * with its one-line reason.
 */
export type PuniOutcomeCostAssessment =
  | { readonly kind: 'assessed'; readonly breakdown: PuniOutcomeBreakdown }
  | { readonly kind: 'refused'; readonly reason: string }
  | { readonly kind: 'failed'; readonly reason: string };

/** The capability "say what the agent work of a period cost per accepted outcome". */
export interface PuniOutcomeCostAssessor {
  /** Assesses `request` for the system-state repository found from `cwd`. */
  assess(cwd: string, request: PuniAssessOutcomesRequest): PuniOutcomeCostAssessment;
}

/**
 * What the assess module needs from its host: the registry, and `fileSystem` and `git`, which
 * its resources name in their own requirements because only a resource sees the ports.
 */
export interface PuniAssessRequirements {
  readonly reviewTemplates: PuniReviewTemplates;
  readonly checkoutRegistry: PuniRepositoryRegistryResource;
}

/** The template list command, optionally printed as JSON. */
export interface PuniAssessTemplatesRequest {
  readonly kind: 'burokrat assess templates';
  readonly json: boolean;
}

/** An `assess outcomes` call's input: the period, rate card and logs; printing is the CLI's. */
export type PuniAssessOutcomesInput = Omit<PuniAssessOutcomesRequest, 'kind' | 'json'>;

/** An `assess templates` call's input, which holds nothing: the call's workspace says where. */
export type PuniAssessTemplatesInput = Readonly<Record<string, never>>;

/** The command signatures of the assess group, by command path. */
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

/** The commands of the assess group, as the command line runs them. */
export type PuniAssessCommandBindings = PuniCommandBindingTable<PuniAssessCommandSignatures>;

/** What the assess module exports: the services of its commands, by command path. */
export interface PuniAssessExports {
  readonly burokratAssessServices: PuniServiceTable<PuniAssessCommandSignatures>;
}
