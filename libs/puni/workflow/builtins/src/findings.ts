import {
  type PuniWorkflowPoint,
  type PuniWorkflowPointCriterion,
  rankPoints,
} from '@puni-monorepo/shared-points';
import type { PuniServiceCall } from '@puni-monorepo/shared-service';

/** One SDK call as a workflow sees it: its bag in, its output out. */
type Call<Input, Output> = (call: PuniServiceCall<Input>) => Promise<{ readonly output: Output }>;

/** What a started review answers: what is reviewed and how, its criteria and its run limit. */
interface ReviewTask {
  readonly criteria?: readonly PuniWorkflowPointCriterion[];
  readonly maxRuns?: number;
}

/** A finding as a review record holds it. */
export interface PuniReviewFinding {
  readonly id: string;
  readonly title: string;
  readonly criteria: readonly string[];
  readonly evidence: readonly string[];
  readonly improvement: string;
  readonly impact: number;
  readonly rationale: string;
  /** The point's confidence, to two places, when an option leads. */
  readonly confidence?: number;
}

/**
 * The part of the `puni.*` SDK a findings review calls, by the shape it relies on. The app binds
 * `review` to the real SDK, so the compiler checks that SDK has this shape.
 */
export interface PuniFindingsSdk {
  readonly burokrat: {
    readonly review: {
      readonly start: Call<
        | { readonly request: string; readonly state: string }
        | { readonly requested: unknown; readonly state: string },
        ReviewTask
      >;
      readonly file: Call<
        {
          readonly state: string;
          readonly title: string;
          readonly topics: string;
          readonly summary: string;
          readonly completed: {
            readonly runs: readonly number[];
            readonly findings: readonly PuniReviewFinding[];
          };
        },
        { readonly path: string; readonly findings: readonly unknown[] }
      >;
    };
    readonly check: Call<
      { readonly repo: 'system-records' },
      { readonly summary: string; readonly findings: readonly unknown[] }
    >;
  };
}

/** What a finding's record says should be done: the resolution, else the recommended option, then the options. */
function improvementOf(point: PuniWorkflowPoint): string {
  const { options, recommended, resolution } = point;
  const textOf = (id: string | undefined) => options.find((option) => option.id === id)?.text;
  const advice = textOf(recommended);
  const decided =
    resolution === undefined
      ? undefined
      : `${resolution.outcome}${
          resolution.option === undefined ? '' : ` ${resolution.option}`
        }${resolution.text === undefined ? '' : ` (${resolution.text})`} by ${resolution.by}: ${resolution.reason}`;
  return [
    advice === undefined ? 'No option is recommended.' : `Recommended: ${advice}`,
    ...options.map(({ id, text, consequences }) => `Option ${id}: ${text} ${consequences}`),
    ...(decided === undefined ? [] : [`Resolution: ${decided}`]),
  ].join(' ');
}

/** The scored `points` as a record's findings, in the order `rankPoints` gives, each with its point's confidence. */
export function findingsOf(points: readonly PuniWorkflowPoint[]): readonly PuniReviewFinding[] {
  return rankPoints(points).map((point) => ({
    id: point.id,
    title: point.title,
    criteria: point.criteria,
    evidence: point.evidence,
    improvement: improvementOf(point),
    impact: point.impact ?? 0,
    rationale: point.rationale ?? '',
    ...(point.confidence === undefined
      ? {}
      : { confidence: Math.round(point.confidence * 100) / 100 }),
  }));
}
