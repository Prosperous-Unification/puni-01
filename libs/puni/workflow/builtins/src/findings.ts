import {
  type PuniPercent,
  type PuniWorkflowPoint,
  type PuniWorkflowPointCriterion,
  proofStanding,
  rankedProvenPoints,
} from '@puni-monorepo/shared-points';
import type { PuniWorkflowSdkCall } from './closing';
import type { PuniRecordsCheckSdk } from './record-task';

/** What a review run keeps of `burokrat review start`; `snapshot` is a working tree's digest, held at `snapshotRef`, and a stress review keeps only criteria and maxRuns. */
export interface PuniReviewTask {
  readonly criteria?: readonly PuniWorkflowPointCriterion[];
  readonly maxRuns?: number;
  readonly root?: string;
  readonly commit?: string;
  readonly snapshot?: string;
  readonly snapshotRef?: string;
}

export interface PuniReviewFinding {
  readonly id: string;
  readonly title: string;
  readonly criteria: readonly string[];
  readonly evidence: readonly string[];
  readonly improvement: string;
  readonly impact: PuniPercent;
  readonly rationale: string;
  /** Present when an option leads. */
  readonly confidence?: PuniPercent;
}

/** Burokrat services that run a review and file its findings with the scored points. */
export interface PuniFindingsSdk extends PuniRecordsCheckSdk {
  readonly burokrat: PuniRecordsCheckSdk['burokrat'] & {
    readonly review: {
      readonly start: PuniWorkflowSdkCall<
        | { readonly request: string; readonly state: string }
        | { readonly requested: unknown; readonly state: string },
        PuniReviewTask
      >;
      readonly file: PuniWorkflowSdkCall<
        {
          readonly state: string;
          readonly title: string;
          readonly topics: string;
          readonly summary: string;
          readonly completed: {
            readonly runs: readonly number[];
            readonly findings: readonly PuniReviewFinding[];
            readonly points: readonly PuniWorkflowPoint[];
          };
        },
        { readonly path: string; readonly findings: readonly unknown[] }
      >;
    };
  };
}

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

/** Every point but a refuted bug, which only the points fence keeps, ranked by {@link rankedProvenPoints}. */
export function findingsOf(points: readonly PuniWorkflowPoint[]): readonly PuniReviewFinding[] {
  const kept = points.filter((point) => proofStanding(point) !== 'refuted');
  return rankedProvenPoints(kept).map((point) => ({
    id: point.id,
    title: point.title,
    criteria: point.criteria,
    evidence: point.evidence,
    improvement: improvementOf(point),
    impact: point.impact ?? 0,
    rationale: point.rationale ?? '',
    ...(point.confidence === undefined ? {} : { confidence: point.confidence }),
  }));
}
