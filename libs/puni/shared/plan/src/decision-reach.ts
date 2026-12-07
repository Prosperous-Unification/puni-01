import { affectedBy, type PuniReachedPoint } from '@puni-monorepo/shared-points';
import {
  itemDays,
  leavesOf,
  type PuniPlanForm2,
  type PuniPlanForm2Draft,
} from '@puni-monorepo/shared-records';

/** What changing one decision of a plan reaches: see {@link reachOf}. */
export interface PuniDecisionReach {
  /** The point changed, and the option it would take; none when its resolution is withdrawn. */
  readonly point: string;
  readonly option?: string | undefined;
  /** The other points reached, each with how. */
  readonly points: readonly PuniReachedPoint[];
  /** The requirements and components that rest on the point changed or one it reopens. */
  readonly design: readonly string[];
  /** The leaves that trace any of those, by number. */
  readonly leaves: readonly string[];
  /** The days of work of those leaves, as the plan's estimating counts them, each leaf once. */
  readonly days: number;
}

/**
 * What changing the point `point` of `plan` to `option` (or withdrawing its resolution) reaches:
 * the points {@link affectedBy} reaches; the requirements and components resting on the point
 * changed or on a point it reopens; and the leaves that trace any of the points reached or any of
 * those design parts, with their days. A point only flagged for review reaches the leaves that trace
 * it, but not through the design, whose parts rest on what was decided, not on what is reviewed.
 *
 * @throws Error naming `point` when the plan holds no such point.
 */
export function reachOf(
  plan: PuniPlanForm2Draft,
  points: PuniPlanForm2['points'],
  point: string,
  option?: string,
): PuniDecisionReach {
  if (!points.some(({ id }) => id === point)) {
    throw new Error(`the plan holds no point ${point}`);
  }
  const reached = affectedBy(points, point, option);
  const reopened = new Set([
    point,
    ...reached.filter(({ effect }) => effect === 'reopen').map(({ id }) => id),
  ]);
  const named = new Set([point, ...reached.map(({ id }) => id)]);
  const { requirements, components } = plan.design;
  const design = [...requirements, ...components]
    .filter(({ points: restsOn = [] }) => restsOn.some((id) => reopened.has(id)))
    .map(({ id }) => id);
  const parts = new Set(design);
  const leaves = leavesOf(plan.workItems).filter(({ traces }) =>
    traces.some(
      ({ kind, id }) =>
        id !== undefined &&
        ((kind === 'point' && named.has(id)) ||
          ((kind === 'requirement' || kind === 'component') && parts.has(id))),
    ),
  );
  const days = leaves.reduce((sum, { estimates }) => sum + itemDays(estimates, plan.estimating), 0);
  return {
    point,
    ...(option === undefined ? {} : { option }),
    points: reached,
    design,
    leaves: leaves.map(({ number }) => number),
    days,
  };
}
