import { riskyFrom } from '@puni-monorepo/shared-plan';
import { openPoints, type PuniWorkflowPoint, withStatuses } from '@puni-monorepo/shared-points';
import { planRunDraftDigest, type PuniPlanRunState, valuesOf } from './plan-run';

/** The review limits of a run whose settings leave them out: see `review` in the plan settings. */
export const planReviewLimits = {
  lowImpactPointsAfter: 3,
  lowImpactBelow: riskyFrom,
  maxReviews: 8,
} as const;

export const reviewLimitsOf = (state: PuniPlanRunState) => ({
  ...planReviewLimits,
  ...valuesOf(state).review,
});

/** The review the owner is at, or is to be at next, is the last one the settings allow. */
export const isLastReview = (state: PuniPlanRunState): boolean =>
  state.reviews.length + 1 >= reviewLimitsOf(state).maxReviews;

/** The number of the round that holds the review after which low-impact points are dropped; none before it. */
function lowImpactRound(state: PuniPlanRunState): number | undefined {
  const { lowImpactPointsAfter } = reviewLimitsOf(state);
  const reviewRounds = state.rounds.flatMap(({ node }, index) =>
    node === 'review' ? [index + 1] : [],
  );
  return reviewRounds[lowImpactPointsAfter - 1];
}

/**
 * Splits newly scored points: those added after the low-impact points limit with an impact below
 * `lowImpactBelow` are dropped, unless the draft traces them.
 */
export function droppedPoints(
  scored: readonly PuniWorkflowPoint[],
  state: PuniPlanRunState,
): { readonly kept: readonly PuniWorkflowPoint[]; readonly dropped: readonly PuniWorkflowPoint[] } {
  const after = lowImpactRound(state);
  const { lowImpactBelow } = reviewLimitsOf(state);
  const traced = new Set(
    (state.proposal?.workItems ?? []).flatMap(({ traces }) =>
      traces.flatMap(({ kind, id }) => (kind === 'point' && id !== undefined ? [id] : [])),
    ),
  );
  const isDropped = ({ id, addedIn, impact, resolution }: PuniWorkflowPoint) =>
    after !== undefined &&
    addedIn !== undefined &&
    Number(addedIn.slice(1)) > after &&
    resolution === undefined &&
    impact !== undefined &&
    impact < lowImpactBelow &&
    !traced.has(id);
  return {
    kept: scored.filter((point) => !isDropped(point)),
    dropped: scored.filter(isDropped),
  };
}

/** Every point still open is deferred to the owner, in `round`, as the last review allowed is reached. */
export function deferredAtLimit(
  points: readonly PuniWorkflowPoint[],
  draft: string,
  maxReviews: number,
  round: string,
): readonly PuniWorkflowPoint[] {
  const open = new Set(openPoints(points, draft).map(({ id }) => id));
  const limit = `the hard limit of ${String(maxReviews)} reviews was reached`;
  return points.map((point) =>
    open.has(point.id)
      ? {
          ...point,
          resolution: {
            outcome: 'deferred',
            effect: 'none',
            reason:
              point.resolution === undefined
                ? `${limit}; deferred to the owner undecided`
                : `${limit}; deferred to the owner with its change (${point.resolution.reason}) not verified in the draft`,
            by: 'rule',
            round,
          },
        }
      : point,
  );
}

/** The points as the review shows them: at the last review, every open one is deferred to the owner. */
export function reviewedPoints(state: PuniPlanRunState): readonly PuniWorkflowPoint[] {
  if (!isLastReview(state)) return state.points;
  const round = `S${String(state.rounds.length + 1)}`;
  const draft = planRunDraftDigest(state);
  return withStatuses(
    deferredAtLimit(state.points, draft, reviewLimitsOf(state).maxReviews, round),
    draft,
  );
}
