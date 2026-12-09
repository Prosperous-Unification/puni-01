import { affectedBy, type PuniReachedPoint } from '@puni-monorepo/shared-points';
import {
  itemDays,
  leavesOf,
  type PuniPlanForm2,
  type PuniPlanForm2Draft,
} from '@puni-monorepo/shared-records';
import { PuniPointUnknown } from './failures';

export interface PuniDecisionReach {
  readonly point: string;
  readonly option?: string | undefined;
  readonly points: readonly PuniReachedPoint[];
  readonly design: readonly string[];
  readonly leaves: readonly string[];
  readonly days: number;
}

/** A point only flagged for review reaches its leaves, not the design, which rests on what was decided. */
export function reachOf(
  plan: PuniPlanForm2Draft,
  points: PuniPlanForm2['points'],
  point: string,
  option?: string,
): PuniDecisionReach {
  if (!points.some(({ id }) => id === point)) {
    throw new PuniPointUnknown({ details: { point } });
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
