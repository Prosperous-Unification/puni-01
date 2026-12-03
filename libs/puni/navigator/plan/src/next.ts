import {
  draftDigest,
  type Plan,
  type PlanTarget,
  pointsOf,
  reviewDigest,
} from '@puni-monorepo/shared-plan';
import type { PlanSettings } from '@puni-monorepo/shared-planning';
import {
  changesToMake,
  findInput,
  mergeInput,
  planCriteria,
  reviewInput,
  verifyInput,
} from '@puni-monorepo/shared-points';

/** Where a reply leads: the node, and the input its task shows. */
export interface PlanNext {
  readonly node: PlanTarget;
  readonly input: Readonly<Record<string, unknown>>;
}

/** What each node is shown. A draft to revise is shown with the notes it was sent back with and the changes to make. */
function inputOf(
  { document, intent, predecessors, work }: Plan,
  { leaf }: PlanSettings,
): PlanNext['input'] {
  const { plan: draft, reviews } = document;
  const points = pointsOf(document.stress);
  const digest = draft === undefined ? '' : draftDigest(draft);
  const { requirements, nonGoals, constraints, design } = intent.intent;
  const { decisions } = design;
  const delivers = { requirements, nonGoals, constraints, decisions };
  const subject = { goal: intent.goal, intent: delivers, draft };
  const notes = reviews.at(-1)?.notes;
  switch (work.next) {
    case 'draft':
      return {
        intent: { ref: document.derivedFrom, document: intent },
        predecessors: { items: predecessors, unchecked: document.unchecked },
        leaf,
        ...(draft === undefined ? {} : { draft, changes: changesToMake(points, digest) }),
        ...(notes === undefined ? {} : { notes }),
      };
    case 'find':
      return findInput(subject, planCriteria, work.added);
    case 'merge':
      return mergeInput({ points, candidates: work.candidates });
    case 'score':
      return { subject, criteria: planCriteria, points };
    case 'verify':
      return verifyInput(subject, planCriteria, points, digest);
    case 'review':
      return {
        draft,
        stress: document.stress === 'off' ? 'off' : 'on',
        digest: draft === undefined ? undefined : reviewDigest(draft, points),
        ...reviewInput(points, digest),
        unchecked: document.unchecked,
        reviews,
      };
    case 'file':
      return { outcome: document.outcome, record: draft?.record };
  }
}

/** Where `plan` stands: the node whose reply comes next, and what it is shown. */
export function nextOf(plan: Plan, settings: PlanSettings): PlanNext {
  return { node: plan.work.next, input: inputOf(plan, settings) };
}
