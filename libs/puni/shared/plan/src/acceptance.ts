import { judgeAcceptance } from '@puni-monorepo/shared-drafting';
import type { PlanDocument } from '@puni-monorepo/shared-records';
import { pointsOf, reviewDigest } from './plan';

/** Why `document` is no accepted plan by what it holds, whatever it says; nothing when it is. */
export function judgePlanAcceptance(document: PlanDocument): string | undefined {
  return document.outcome === 'accepted'
    ? judgeAcceptance('plan', document, reviewDigest(document.plan, pointsOf(document.stress)))
    : `it is ${document.outcome}`;
}
