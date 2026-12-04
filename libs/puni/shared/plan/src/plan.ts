import { digestOfDraft } from '@puni-monorepo/shared-drafting';
import type { Point } from '@puni-monorepo/shared-points';
import type { PlanDocument, PlanDraft } from '@puni-monorepo/shared-records';

/** The digest of `draft` alone, which a verification names. */
export function draftDigest(draft: PlanDraft): string {
  return digestOfDraft(draft);
}

/** The digest of `draft` and `points` together, which a review names. */
export function reviewDigest(draft: PlanDraft, points: readonly Point[]): string {
  return digestOfDraft([draft, points]);
}

/** The points of `stress`, none where it is off. */
export function pointsOf(stress: PlanDocument['stress']): readonly Point[] {
  return stress === 'off' ? [] : stress.points;
}
