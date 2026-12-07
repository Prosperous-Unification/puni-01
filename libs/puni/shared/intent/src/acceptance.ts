import { digestOfDraft, judgeAcceptance } from '@puni-monorepo/shared-drafting';
import type { PuniIntentDocument, PuniIntentDraft } from '@puni-monorepo/shared-records';

/**
 * All that a review of `draft` is of, whose digest names it: the draft, the inspection it is made
 * from, and the plans it replaces with the group they are.
 */
export function reviewedIntent(
  { derivedFrom, group, replaces }: Pick<PuniIntentDocument, 'derivedFrom' | 'group' | 'replaces'>,
  draft: PuniIntentDraft,
): object {
  return { intent: draft, inspection: derivedFrom, group: group ?? null, replaces };
}

/** Why `document` is no accepted intent by what it holds, whatever it says; nothing when it is. */
export function judgeIntentAcceptance(document: PuniIntentDocument): string | undefined {
  return document.outcome === 'accepted'
    ? judgeAcceptance('intent', document, digestOfDraft(reviewedIntent(document, document.intent)))
    : `it is ${document.outcome}`;
}
