import { digestOfDraft } from '@puni-monorepo/shared-drafting';
import type { PuniWorkflowPoint } from '@puni-monorepo/shared-points';
import type { PuniPlanDocument, PuniPlanDraft } from '@puni-monorepo/shared-records';

/** The digest of `draft` alone, which a verification names. */
export function draftDigest(draft: PuniPlanDraft): string {
  return digestOfDraft(draft);
}

/** The digest of `draft` and `points` together, which a review names. */
export function reviewDigest(draft: PuniPlanDraft, points: readonly PuniWorkflowPoint[]): string {
  return digestOfDraft([draft, points]);
}

/** The points of `stress`, none where it is off. */
export function pointsOf(stress: PuniPlanDocument['stress']): readonly PuniWorkflowPoint[] {
  return stress === 'off' ? [] : stress.points;
}
