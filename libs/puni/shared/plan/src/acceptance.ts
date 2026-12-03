import { judgeAcceptance } from '@puni-monorepo/shared-drafting';
import { openPoints } from '@puni-monorepo/shared-points';
import type { PlanDocument } from '@puni-monorepo/shared-records';
import { draftDigest, pointsOf, reviewDigest } from './plan';

/** Why `document` is no accepted plan by what it holds, whatever it says; nothing when it is. */
export function judgePlanAcceptance(document: PlanDocument): string | undefined {
  if (document.outcome !== 'accepted') return `it is ${document.outcome}`;
  const points = pointsOf(document.stress);
  const open = openPoints(points, draftDigest(document.plan)).map(({ id }) => id);
  return open.length > 0
    ? `these points are not resolved and done: ${open.join(', ')}`
    : judgeAcceptance('plan', document, reviewDigest(document.plan, points));
}
