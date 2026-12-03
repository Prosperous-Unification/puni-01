import { digestOfDraft } from '@puni-monorepo/shared-drafting';
import { type Intent, type IntentTarget, reviewedIntent } from '@puni-monorepo/shared-intent';
import type { IntentSettings } from '@puni-monorepo/shared-planning';

/** Where a reply leads: the node, and the input its task shows. */
export interface IntentNext {
  readonly node: IntentTarget;
  readonly input: Readonly<Record<string, unknown>>;
}

/** What each node is shown. A draft to revise is shown with the notes it was sent back with. */
function inputOf({ document, work }: Intent, { traceAt }: IntentSettings): IntentNext['input'] {
  const { intent: draft, reviews, goal, direction, basis, derivedFrom } = document;
  const replaces = { group: document.group ?? null, plans: document.replaces };
  const notes = reviews.at(-1)?.notes;
  switch (work.next) {
    case 'draft':
      return {
        goal,
        direction,
        basis,
        inspection: derivedFrom,
        replaces,
        traceAt,
        ...(draft === undefined ? {} : { draft }),
        ...(notes === undefined ? {} : { notes }),
      };
    case 'review':
      return {
        draft,
        inspection: derivedFrom,
        replaces,
        digest: draft === undefined ? undefined : digestOfDraft(reviewedIntent(document, draft)),
        reviews,
      };
    case 'file':
      return { outcome: document.outcome, record: draft?.record };
  }
}

/** Where `intent` stands: the node whose reply comes next, and what it is shown. */
export function nextOf(intent: Intent, settings: IntentSettings): IntentNext {
  return { node: intent.work.next, input: inputOf(intent, settings) };
}
