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

/** The digest of the work of a plan of form 2 and its points together, which a build claims it by. */
export function form2Digest(plan: PlanForm2Draft, points: PlanForm2['points']): string {
  return digestOfDraft([plan, points]);
}

/**
 * The digest its owner accepts a plan of form 2 by: its work and points, and what else changes
 * what the acceptance means: the plans it replaces, whether it is reshaped, which lets parts be
 * missing, and its size.
 */
export function acceptedForm2Digest({
  plan,
  points,
  replaces,
  reshaped,
  size,
}: Pick<PlanForm2, 'points' | 'replaces' | 'reshaped' | 'size'> & {
  readonly plan: PlanForm2Draft;
}): string {
  return digestOfDraft([plan, points, { replaces, reshaped, size }]);
}

/** Why `document` is no accepted plan of form 2 by what it holds; nothing when it is. */
export function judgeForm2Acceptance(document: PlanForm2): string | undefined {
  if (document.outcome !== 'accepted') return `it is ${document.outcome}`;
  const { plan, points } = document;
  const open = openPoints(points, digestOfDraft(plan)).map(({ id }) => id);
  return open.length > 0
    ? `these points are not resolved and done: ${open.join(', ')}`
    : judgeAcceptance('plan', document, acceptedForm2Digest({ ...document, plan }));
}
