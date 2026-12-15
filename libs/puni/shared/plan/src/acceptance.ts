import { digestOfDraft, judgeAcceptance } from '@puni-monorepo/shared-drafting';
import {
  delegatedForOwner,
  openPoints,
  type PuniWorkflowPoint,
} from '@puni-monorepo/shared-points';
import { type } from 'arktype';
import {
  inPercent,
  type PuniPlanAgreed,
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

/**
 * The digest an acceptance of a plan names: of its work, its points, what it replaces, whether it is
 * reshaped and its size, and, in a plan made together, what was `agreed`, so a yes is bound to what
 * the person was shown. A plan with nothing agreed digests as it did before `puni.plan/8`.
 */
export function acceptedForm2Digest({
  plan,
  points,
  replaces,
  reshaped,
  size,
  agreed,
}: Pick<PuniPlanForm2, 'replaces' | 'reshaped' | 'size'> & {
  readonly plan: PuniPlanForm2Draft;
  readonly points: readonly PuniWorkflowPoint[];
  readonly agreed?: PuniPlanAgreed | undefined;
}): string {
  const bound = { replaces, reshaped, size };
  return digestOfDraft(
    agreed === undefined ? [plan, points, bound] : [plan, points, bound, agreed],
  );
}

/** The bars of `autonomy.accept` in the settings a plan was filed under; other keys may be there. */
const filedAcceptBars = type({
  values: {
    'autonomy?': { 'accept?': { ownerAt: '0 <= number <= 100', agentFrom: '0 <= number <= 100' } },
  },
});

function acceptBarsOf(settings: unknown) {
  const read = filedAcceptBars(settings);
  return read instanceof type.errors ? undefined : read.values.autonomy?.accept;
}

/**
 * A plan a point makes risky is accepted by its owner, never waived; so is one whose points agents
 * decided for the owner, unless each is under the bars of its settings' `autonomy.accept`.
 */
export function judgeForm2Acceptance(document: PuniPlanForm2): string | undefined {
  if (document.outcome !== 'accepted') return `it is ${document.outcome}`;
  const { plan, points, acceptance } = document;
  const open = openPoints(points, digestOfDraft(plan)).map(({ id }) => id);
  if (open.length > 0) return `these points are not resolved and done: ${open.join(', ')}`;
  const risky = inPercent(document).points.flatMap((point) => riskReasonOf(point) ?? []);
  if (acceptance.kind === 'waived' && risky.length > 0) {
    return `a risky plan is accepted by its owner, never under a waiver: ${risky.join('; ')}`;
  }
  const delegated = delegatedForOwner(inPercent(document).points, acceptBarsOf(document.settings));
  if (acceptance.kind === 'waived' && delegated.length > 0) {
    const ids = delegated.join(', ');
    return `the run's agents decided ${ids} for its owner, who must accept it: no bars of autonomy.accept in its settings let a waiver stand for them`;
  }
  return judgeAcceptance('plan', document, acceptedForm2Digest({ ...document, plan }));
}
