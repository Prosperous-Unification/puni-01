import { digestOfDraft, judgeAcceptance } from '@puni-monorepo/shared-drafting';
import type { IntentDocument } from '@puni-monorepo/shared-records';

/** Why `document` is no accepted intent by what it holds, whatever it says; nothing when it is. */
export function judgeIntentAcceptance(document: IntentDocument): string | undefined {
  return document.outcome === 'accepted'
    ? judgeAcceptance('intent', document, digestOfDraft(document.intent))
    : `it is ${document.outcome}`;
}
