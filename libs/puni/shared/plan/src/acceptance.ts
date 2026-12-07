import { digestOfDraft, judgeAcceptance } from '@puni-monorepo/shared-drafting';
import { openPoints } from '@puni-monorepo/shared-points';
import type {
  PuniPlanDocument,
  PuniPlanForm2,
  PuniPlanForm2Draft,
} from '@puni-monorepo/shared-records';
import { draftDigest, pointsOf, reviewDigest } from './plan';
import { riskReasonOf } from './plan-risk';

/** Why `document` is no accepted plan by what it holds, whatever it says; nothing when it is. */
export function judgePlanAcceptance(document: PuniPlanDocument): string | undefined {
  if (document.outcome !== 'accepted') return `it is ${document.outcome}`;
  const points = pointsOf(document.stress);
  const open = openPoints(points, draftDigest(document.plan)).map(({ id }) => id);
  return open.length > 0
    ? `these points are not resolved and done: ${open.join(', ')}`
    : judgeAcceptance('plan', document, reviewDigest(document.plan, points));
}

/** The digest of the work of a plan of form 2 and its points together, which a build claims it by. */
export function form2Digest(plan: PuniPlanForm2Draft, points: PuniPlanForm2['points']): string {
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
}: Pick<PuniPlanForm2, 'points' | 'replaces' | 'reshaped' | 'size'> & {
  readonly plan: PuniPlanForm2Draft;
}): string {
  return digestOfDraft([plan, points, { replaces, reshaped, size }]);
}

/**
 * Why `document` is no accepted plan of form 2 by what it holds; nothing when it is. A plan that
 * one of its points makes risky, as `riskOf` says, is accepted by its owner, never under a waiver;
 * so is one whose points the run's agents decided for its owner, whose acceptance ratifies them.
 */
export function judgeForm2Acceptance(document: PuniPlanForm2): string | undefined {
  if (document.outcome !== 'accepted') return `it is ${document.outcome}`;
  const { plan, points, acceptance } = document;
  const open = openPoints(points, digestOfDraft(plan)).map(({ id }) => id);
  if (open.length > 0) return `these points are not resolved and done: ${open.join(', ')}`;
  const risky = points.flatMap((point) => riskReasonOf(point) ?? []);
  if (acceptance.kind === 'waived' && risky.length > 0) {
    return `a risky plan is accepted by its owner, never under a waiver: ${risky.join('; ')}`;
  }
  const delegated = points.filter(({ resolution }) => resolution?.by === 'delegate');
  if (acceptance.kind === 'waived' && delegated.length > 0) {
    const ids = delegated.map(({ id }) => id).join(', ');
    return `the run's agents decided ${ids} for its owner, who must accept it, never a waiver`;
  }
  return judgeAcceptance('plan', document, acceptedForm2Digest({ ...document, plan }));
}
