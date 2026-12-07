import { digestOfDraft } from '@puni-monorepo/shared-drafting';
import type { PuniWorkflowPoint } from '@puni-monorepo/shared-points';
import type { PuniPlanDocument, PuniPlanDraft } from '@puni-monorepo/shared-records';

export function draftDigest(draft: PuniPlanDraft): string {
  return digestOfDraft(draft);
}

export function reviewDigest(draft: PuniPlanDraft, points: readonly PuniWorkflowPoint[]): string {
  return digestOfDraft([draft, points]);
}

export function pointsOf(stress: PuniPlanDocument['stress']): readonly PuniWorkflowPoint[] {
  return stress === 'off' ? [] : stress.points;
}
