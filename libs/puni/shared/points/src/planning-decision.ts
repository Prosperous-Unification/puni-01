import type { ownerDecisionSchema } from './replies';
import type { PuniWorkflowPoint } from './point';
import { followChanges, type PuniReachedPoint, relationsOf } from './relations';
import { takeDecisions } from './steps';
import { type PuniPointSettlingSettings, settledPoints } from './resolving';

/** Evidence that must stand before a planning recommendation can be taken or noted automatically. */
export function ownerDecisionReason(
  point: PuniWorkflowPoint,
  points: readonly PuniWorkflowPoint[],
): string | undefined {
  if (point.reopened !== undefined) return point.reopened;
  if (!point.evidence.some((line) => line.trim() !== '')) return 'no supporting evidence';
  const option = point.options.find(({ id }) => id === point.recommended);
  if (option === undefined) return 'no recommended option';
  if (!option.reversible) return 'the recommendation is irreversible';
  for (const relation of relationsOf(point)) {
    const target = points.find(({ id }) => id === relation.to);
    const resolution = target?.resolution;
    if (
      resolution?.outcome !== 'chosen' ||
      target?.verification?.holds === false ||
      ((relation.kind === 'assumes' || relation.kind === 'refines') &&
        relation.option !== undefined &&
        resolution.option !== relation.option) ||
      (relation.kind === 'conflicts' &&
        point.recommended === relation.option &&
        resolution.option === relation.toOption)
    ) {
      return `the recommendation depends on ${relation.to}`;
    }
  }
  return undefined;
}

/** The producer and the acceptance judge apply the same exclusive impact and inclusive confidence bounds. */
export function routinePlanningResolution(
  point: PuniWorkflowPoint,
  points: readonly PuniWorkflowPoint[],
  settings: PuniPointSettlingSettings,
) {
  if ((point.impact ?? 100) >= settings.ownerAt || ownerDecisionReason(point, points) !== undefined)
    return undefined;
  const [settled] = settledPoints([{ ...point, resolution: undefined }], settings);
  const resolution = settled?.resolution;
  return resolution?.outcome === 'chosen' ? { ...resolution, by: 'delegate' as const } : resolution;
}

/** A fresh score can change the recommendation even when a full rescore used the same inputs. */
export function pointAfterRescoring(
  point: PuniWorkflowPoint,
  prior: PuniWorkflowPoint,
  identity: { readonly previous: string | undefined; readonly current: string | undefined },
): PuniWorkflowPoint {
  if (identity.previous === undefined) return point;
  if (
    identity.previous === identity.current &&
    prior.recommended === point.recommended &&
    prior.confidence === point.confidence &&
    prior.impact === point.impact
  )
    return point;
  return {
    ...point,
    resolution: undefined,
    verification: undefined,
    reopened: 'decision evidence changed',
  };
}

function personalDecisionProblem(decisions: readonly (typeof ownerDecisionSchema.infer)[]) {
  if (
    decisions.some(
      ({ said, outcome }) => said === 'reading' || outcome === 'deferred' || outcome === 'held',
    )
  ) {
    return {
      code: 'owner-decision',
      reason:
        'Resolve the required decision in your own words. A draft change needs independent verification.',
    };
  }
  return undefined;
}

export function followedOwnerDecisions(
  state: {
    readonly points: readonly PuniWorkflowPoint[];
    readonly flagged?: readonly PuniReachedPoint[] | undefined;
  },
  decisions: readonly (typeof ownerDecisionSchema.infer)[],
  { requiresPersonalDecision }: { readonly requiresPersonalDecision: boolean },
) {
  const problem = requiresPersonalDecision ? personalDecisionProblem(decisions) : undefined;
  if (problem) return problem;
  const decided = takeDecisions(state.points, decisions);
  if ('code' in decided) return decided;
  const { points, flagged } = followChanges(state.points, decided.update.points ?? state.points);
  const answered = new Set(decisions.map(({ point }) => point));
  const kept = (state.flagged ?? []).filter(({ id }) => !answered.has(id));
  const all = [...kept, ...flagged.filter(({ id }) => !kept.some((prior) => prior.id === id))];
  return { update: { ...decided.update, points, flagged: all } };
}
