import { digestOfDraft, judgeAcceptance } from '@puni-monorepo/shared-drafting';
import { openPoints, type PuniWorkflowPoint } from '@puni-monorepo/shared-points';
import {
  inPercent,
  type PuniPlanForm2,
  type PuniPlanForm2Draft,
} from '@puni-monorepo/shared-records';
import { riskReasonOf } from './plan-risk';

export function form2Digest(
  plan: PuniPlanForm2Draft,
  points: readonly PuniWorkflowPoint[],
): string {
  return digestOfDraft([plan, points]);
}

export function acceptedForm2Digest({
  plan,
  points,
  replaces,
  reshaped,
  size,
}: Pick<PuniPlanForm2, 'replaces' | 'reshaped' | 'size'> & {
  readonly plan: PuniPlanForm2Draft;
  readonly points: readonly PuniWorkflowPoint[];
}): string {
  return digestOfDraft([plan, points, { replaces, reshaped, size }]);
}

/** A plan a point makes risky, or whose points agents decided, is accepted by its owner, never waived. */
export function judgeForm2Acceptance(document: PuniPlanForm2): string | undefined {
  if (document.outcome !== 'accepted') return `it is ${document.outcome}`;
  const { plan, points, acceptance } = document;
  const open = openPoints(points, digestOfDraft(plan)).map(({ id }) => id);
  if (open.length > 0) return `these points are not resolved and done: ${open.join(', ')}`;
  const risky = inPercent(document).points.flatMap((point) => riskReasonOf(point) ?? []);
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
