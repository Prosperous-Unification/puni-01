import { isRecord } from '@puni-monorepo/shared-checkout';
import {
  bugProofCountsOf,
  isPercent,
  percentText,
  proofEligibilityProblem,
  proofStanding,
  type PuniBugProofCounts,
  type PuniPercent,
  type PuniReviewFinding,
  type PuniWorkflowPoint,
  reviewFindingsOf,
} from '@puni-monorepo/shared-points';
import { type } from 'arktype';
import { type PuniRunLink, runLinkSchema } from './document-parts';
import { slugPattern } from './records-schema';
import { PuniReviewRecordInvalid } from './failures';
import { requireImpactOrder, requireProvingRuns, requireStandingOrder } from './review-proofs';

export interface PuniReviewCriterion {
  readonly id: string;
  readonly goal: string;
  readonly guidance?: string;
}

export interface PuniReviewCandidate {
  readonly title: string;
  readonly criteria: readonly string[];
  readonly evidence: readonly string[];
  readonly improvement: string;
}

export interface PuniReviewRecord {
  readonly subject: string;
  readonly instruction: string;
  readonly criteria: readonly PuniReviewCriterion[];
  readonly template?: { readonly id: string; readonly version: string };
  readonly snapshot?: string;
  readonly model?: string;
  readonly effort?: string;
  /** Absent for a review filed outside a run, and in records filed before reviews named theirs. */
  readonly run?: PuniRunLink;
  readonly filing?: string;
  readonly runs: readonly number[];
  readonly maxRuns: number;
  readonly stop: 'no-new-findings' | 'run-limit';
  readonly findings: readonly (PuniReviewCandidate & {
    readonly id: string;
    readonly impact: PuniPercent;
    readonly rationale: string;
    /** Absent where no option leads, and in records filed before findings carried it. */
    readonly confidence?: PuniPercent;
  })[];
  /** Present when the record carries the bug-proofs line, counted from its fence's points. */
  readonly bugProofs?: PuniBugProofCounts;
}

export interface PuniReviewProofContext {
  readonly points: readonly PuniWorkflowPoint[];
  readonly mark?: 'bug-proofs' | undefined;
  readonly commit?: string | undefined;
}

/**
 * How a review writes its scores: `percent` as every review now does; `tenths` as reviews were filed
 * before, an impact from 1 to 10 and a confidence from 0 to 1.
 */
export type PuniReviewScale = 'percent' | 'tenths';

function refuse(field: string, expected: string): never {
  throw new PuniReviewRecordInvalid({ details: { reason: `${field} must ${expected}` } });
}

function object(value: unknown, field: string): Readonly<Record<string, unknown>> {
  return isRecord(value) ? value : refuse(field, 'be an object');
}

function list(value: unknown, field: string): readonly unknown[] {
  return Array.isArray(value) ? Array.from(value) : refuse(field, 'be an array');
}

function nonempty<T>(values: readonly T[], field: string): readonly T[] {
  return values.length > 0 ? values : refuse(field, 'contain at least one entry');
}

function unique(values: readonly string[], field: string): readonly string[] {
  return new Set(values).size === values.length ? values : refuse(field, 'contain unique IDs');
}

function integer(
  value: unknown,
  field: string,
  min: number,
  max = Number.MAX_SAFE_INTEGER,
): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max
    ? value
    : refuse(field, `be an integer from ${String(min)} to ${String(max)}`);
}

function fraction(value: unknown, field: string): number {
  return typeof value === 'number' && value >= 0 && value <= 1
    ? value
    : refuse(field, 'be a number from 0 to 1');
}

function score(value: unknown, field: string, scale: PuniReviewScale, what: 'impact' | 'share') {
  if (scale === 'percent') {
    return isPercent(value)
      ? value
      : refuse(field, 'be a percentage, a whole number from 0 to 100');
  }
  return what === 'impact' ? integer(value, field, 1, 10) : fraction(value, field);
}

function string(value: unknown, field: string): string {
  return typeof value === 'string' && value.trim() !== ''
    ? value
    : refuse(field, 'be non-empty text');
}

function matching(value: unknown, field: string, pattern: RegExp, expected: string): string {
  return typeof value === 'string' && pattern.exec(value)?.[0] === value
    ? value
    : refuse(field, expected);
}

function slug(value: unknown, field: string): string {
  return matching(
    value,
    field,
    slugPattern,
    'be a lowercase ID of letters and digits joined by hyphens',
  );
}

function readRun(value: unknown): PuniRunLink {
  const run = runLinkSchema(value);
  return run instanceof type.errors ? refuse('run', `name a workflow run: ${run.summary}`) : run;
}

function readCriterion(value: unknown, index: number): PuniReviewCriterion {
  const field = `criteria[${String(index)}]`;
  const criterion = object(value, field);
  return {
    id: slug(criterion['id'], `${field}.id`),
    goal: string(criterion['goal'], `${field}.goal`),
    ...(criterion['guidance'] === undefined
      ? {}
      : { guidance: string(criterion['guidance'], `${field}.guidance`) }),
  };
}

function readCandidate(
  finding: Readonly<Record<string, unknown>>,
  field: string,
  criterionIds: ReadonlySet<string>,
): PuniReviewCandidate {
  const criteriaField = `${field}.criteria`;
  const criteria = unique(
    nonempty(list(finding['criteria'], criteriaField), criteriaField).map((value) => {
      const id = slug(value, criteriaField);
      return criterionIds.has(id)
        ? id
        : refuse(criteriaField, `reference a known criterion, got ${id}`);
    }),
    criteriaField,
  );
  const evidenceField = `${field}.evidence`;
  return {
    title: string(finding['title'], `${field}.title`),
    criteria,
    evidence: nonempty(list(finding['evidence'], evidenceField), evidenceField).map((value) =>
      string(value, evidenceField),
    ),
    improvement: string(finding['improvement'], `${field}.improvement`),
  };
}

export function parseReviewCandidate(
  value: unknown,
  criteria: readonly PuniReviewCriterion[],
): PuniReviewCandidate {
  return readCandidate(
    object(value, 'candidate'),
    'candidate',
    new Set(criteria.map(({ id }) => id)),
  );
}

export function parseReviewCriteria(value: unknown): readonly PuniReviewCriterion[] {
  const criteria = nonempty(list(value, 'criteria'), 'criteria').map(readCriterion);
  unique(
    criteria.map(({ id }) => id),
    'criteria',
  );
  return criteria;
}

function readFinding(
  value: unknown,
  index: number,
  criterionIds: ReadonlySet<string>,
  scale: PuniReviewScale,
): PuniReviewRecord['findings'][number] {
  const field = `findings[${String(index)}]`;
  const finding = object(value, field);
  return {
    id: slug(finding['id'], `${field}.id`),
    ...readCandidate(finding, field, criterionIds),
    impact: score(finding['impact'], `${field}.impact`, scale, 'impact'),
    rationale: string(finding['rationale'], `${field}.rationale`),
    ...(finding['confidence'] === undefined
      ? {}
      : { confidence: score(finding['confidence'], `${field}.confidence`, scale, 'share') }),
  };
}

function readTemplate(value: unknown): NonNullable<PuniReviewRecord['template']> {
  const template = object(value, 'template');
  return {
    id: slug(template['id'], 'template.id'),
    version: matching(
      template['version'],
      'template.version',
      /^[1-9]\d*$/u,
      'be a positive whole-number version',
    ),
  };
}

export function reviewStopReason(
  runs: readonly number[],
  maxRuns: number,
): PuniReviewRecord['stop'] | undefined {
  if (runs.length > 1 && runs.at(-1) === 0) return 'no-new-findings';
  if (runs.length === maxRuns) return 'run-limit';
  return undefined;
}

function readStop(
  stop: unknown,
  runs: readonly number[],
  maxRuns: number,
  { findings, refuted }: { readonly findings: number; readonly refuted: number | undefined },
): PuniReviewRecord['stop'] {
  if (runs.length > maxRuns) refuse('runs', 'fit within maxRuns');
  if (runs.reduce((sum, run) => sum + run, 0) !== findings + (refuted ?? 0)) {
    refuse(
      'runs',
      refuted === undefined
        ? 'sum to the number of findings'
        : 'sum to the number of findings plus the refuted points in the puni-points block',
    );
  }
  if (runs.slice(1, -1).includes(0)) {
    refuse('runs', 'end on the first follow-up run with zero new findings');
  }
  const expected = reviewStopReason(runs, maxRuns);
  if (expected !== undefined && stop === expected) return expected;
  return refuse(
    'stop',
    'be no-new-findings after a follow-up run that found nothing new, or run-limit when maxRuns is reached first',
  );
}

function requireEligibleProofs(points: readonly PuniWorkflowPoint[]): void {
  for (const point of points) {
    const problem = proofEligibilityProblem(point);
    if (problem !== undefined) {
      throw new PuniReviewRecordInvalid({
        details: {
          reason: `the point ${point.id} of a record with the Bug proofs line breaks proof eligibility: ${problem}`,
        },
      });
    }
  }
}

const findingFields = [
  'title',
  'criteria',
  'evidence',
  'improvement',
  'impact',
  'rationale',
  'confidence',
] as const satisfies readonly (keyof PuniReviewFinding)[];

function fieldText(finding: PuniReviewFinding, field: (typeof findingFields)[number]): string {
  const held = finding[field];
  if (held === undefined) return 'none';
  if (field === 'impact' || field === 'confidence') return percentText(Number(held));
  return JSON.stringify(held);
}

// What the first missing, extra or differing filed finding breaks, or undefined when all equal.
function findingsMismatch(
  filed: readonly PuniReviewFinding[],
  generated: readonly PuniReviewFinding[],
): string | undefined {
  const generatedOf = new Map(generated.map((finding) => [finding.id, finding]));
  const filedIds = new Set(filed.map(({ id }) => id));
  const missing = generated.find(({ id }) => !filedIds.has(id));
  if (missing !== undefined) return `gives ${missing.id}, which the Findings lack`;
  for (const finding of filed) {
    const expected = generatedOf.get(finding.id);
    if (expected === undefined) return `gives no finding ${finding.id}, which the Findings hold`;
    const field = findingFields.find(
      (each) => fieldText(finding, each) !== fieldText(expected, each),
    );
    if (field !== undefined) {
      return `gives ${finding.id} the ${field} ${fieldText(expected, field)}, not ${fieldText(finding, field)}`;
    }
  }
  const at = generated.findIndex(({ id }, index) => filed[index]?.id !== id);
  return at === -1
    ? undefined
    : `ranks ${generated[at]?.id ?? ''} at position ${String(at + 1)}, where the Findings have ${filed[at]?.id ?? ''}`;
}

function requireGeneratedFindings(
  filed: readonly PuniReviewFinding[],
  points: readonly PuniWorkflowPoint[],
): void {
  const mismatch = findingsMismatch(filed, reviewFindingsOf(points, { proving: true }));
  if (mismatch !== undefined) {
    refuse(
      'findings',
      `be generated from the puni-points block of a record with the Bug proofs line, which ${mismatch}`,
    );
  }
}

/**
 * With its fence's points, runs also count refuted bugs. Marked `bug-proofs`, its scores are
 * percentages, every fence point meets {@link proofEligibilityProblem}, findings rank by proof
 * standing, each test ran at its source, and findings are {@link reviewFindingsOf} with `proving`.
 */
export function parseReviewRecord(
  value: unknown,
  scale: PuniReviewScale = 'percent',
  context?: PuniReviewProofContext,
): PuniReviewRecord {
  const review = object(value, 'review');
  const criteria = parseReviewCriteria(review['criteria']);
  const criterionIds = new Set(criteria.map(({ id }) => id));
  const findings = list(review['findings'], 'findings').map((finding, index) =>
    readFinding(finding, index, criterionIds, scale),
  );
  unique(
    findings.map(({ id }) => id),
    'findings.id',
  );
  const proving = context?.mark === 'bug-proofs' ? context : undefined;
  if (proving === undefined) {
    if (review['bugProofs'] !== undefined) {
      refuse('bugProofs', 'be counted from the points of a review marked bug-proofs');
    }
    requireImpactOrder(findings);
  } else {
    if (scale === 'tenths') {
      refuse(
        'findings',
        'give their impact and confidence as percentages in a record with the Bug proofs line',
      );
    }
    requireEligibleProofs(proving.points);
    requireStandingOrder(findings, proving.points);
  }
  const runs = nonempty(list(review['runs'], 'runs'), 'runs').map((run) => integer(run, 'runs', 0));
  const maxRuns = integer(review['maxRuns'], 'maxRuns', 1);
  const snapshot =
    review['snapshot'] === undefined
      ? undefined
      : matching(review['snapshot'], 'snapshot', /^[a-f0-9]{64}$/u, 'be a SHA-256 digest');
  if (proving !== undefined) {
    requireProvingRuns(proving.points, { snapshot, commit: proving.commit });
    requireGeneratedFindings(findings, proving.points);
  }
  return {
    subject: string(review['subject'], 'subject'),
    instruction: string(review['instruction'], 'instruction'),
    criteria,
    ...(review['template'] === undefined ? {} : { template: readTemplate(review['template']) }),
    ...(snapshot === undefined ? {} : { snapshot }),
    ...(review['model'] === undefined ? {} : { model: string(review['model'], 'model') }),
    ...(review['effort'] === undefined ? {} : { effort: string(review['effort'], 'effort') }),
    ...(review['run'] === undefined ? {} : { run: readRun(review['run']) }),
    ...(review['filing'] === undefined ? {} : { filing: string(review['filing'], 'filing') }),
    runs,
    maxRuns,
    stop: readStop(review['stop'], runs, maxRuns, {
      findings: findings.length,
      refuted: context?.points.filter((point) => proofStanding(point) === 'refuted').length,
    }),
    findings,
    ...(proving === undefined ? {} : { bugProofs: bugProofCountsOf(proving.points) }),
  };
}
