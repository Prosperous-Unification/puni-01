import { digestOfDraft, judgeAcceptance } from '@puni-monorepo/shared-drafting';
import { openPoints } from '@puni-monorepo/shared-points';
import type { PlanDocument, PlanForm2, PlanForm2Draft } from '@puni-monorepo/shared-records';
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

/** The digest of the work of a plan of form 2 and its points together, which its owner accepts. */
export function form2Digest(plan: PlanForm2Draft, points: PlanForm2['points']): string {
  return digestOfDraft([plan, points]);
}

/** Why `document` is no accepted plan of form 2 by what it holds; nothing when it is. */
export function judgeForm2Acceptance(document: PlanForm2): string | undefined {
  if (document.outcome !== 'accepted') return `it is ${document.outcome}`;
  const { plan, points } = document;
  const open = openPoints(points, digestOfDraft(plan)).map(({ id }) => id);
  return open.length > 0
    ? `these points are not resolved and done: ${open.join(', ')}`
    : judgeAcceptance('plan', document, form2Digest(plan, points));
}
