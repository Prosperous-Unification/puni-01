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

export interface PuniHarnessUsage {
  /** Oldest first; rows of only zeros are left out. */
  readonly rows: readonly PuniUsageRow[];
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

/** Which evidence linked a delivery to its run, in the order the rules are tried. */
export type PuniDeliveryEvidence =
  'report-lists-commit' | 'report-lists-brought-commit' | 'record-run-link';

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
export interface PuniDeliveries {
  /** State first, then records. */
  readonly counts: readonly PuniDeliveryCount[];
  /** State first, then records, each oldest first. */
  readonly rows: readonly PuniDelivery[];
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

export interface PuniDeliveriesResource {
  /**
   * Refuses a shallow or partial checkout before reading anything, then reads each fetched
   * `origin/main` and the build reports filed in the records committed at the records tip. It
   * never fetches; local commits, local `main` and uncommitted records change nothing.
   */
  list(
    state: PuniDeliveringRepository,
    records: PuniDeliveringRepository,
    period: PuniUsagePeriod,
  ): PuniDeliveries;
}

type PuniOutcomeCostAssessment =
  { readonly kind: 'assessed'; readonly breakdown: PuniOutcomeBreakdown } | PuniCallStop;

export interface PuniOutcomeCostAssessor {
  assess(cwd: string, request: PuniAssessOutcomesInput): PuniOutcomeCostAssessment;
}

export interface PuniAssessRequirements {
  readonly reviewTemplates: PuniReviewTemplates;
  readonly checkoutRegistry: PuniRepositoryRegistryResource;
}

interface PuniAssessTemplatesRequest {
  readonly kind: 'burokrat assess templates';
  readonly json: boolean;
}

type PuniAssessOutcomesInput = Omit<PuniAssessOutcomesRequest, 'kind' | 'json'>;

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
