import type { PuniPercent } from './percent';
import { type PuniWorkflowPoint, rankedPoints } from './point';
import { proofStanding, rankedProvenPoints } from './proof';

export interface PuniReviewFinding {
  readonly id: string;
  readonly title: string;
  readonly criteria: readonly string[];
  readonly evidence: readonly string[];
  readonly improvement: string;
  readonly impact: PuniPercent;
  readonly rationale: string;
  readonly confidence?: PuniPercent;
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

/**
 * Filing and reading share it. `proving`, as a review marked `bug-proofs` is: every point but a
 * refuted bug, which only the points fence keeps, ranked by {@link rankedProvenPoints}; otherwise
 * every point by {@link rankedPoints}. An unscored point gets impact 0 and a blank rationale.
 */
export function reviewFindingsOf(
  points: readonly PuniWorkflowPoint[],
  { proving }: { readonly proving: boolean },
): readonly PuniReviewFinding[] {
  const ranked = proving
    ? rankedProvenPoints(points.filter((point) => proofStanding(point) !== 'refuted'))
    : rankedPoints(points);
  return ranked.map((point) => ({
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
