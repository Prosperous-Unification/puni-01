import { unresolvedTraces } from '@puni-monorepo/shared-drafting';
import type { AcceptedIntent, PlanDraftReply, PredecessorItems } from '@puni-monorepo/shared-plan';
import type { RecordRef } from '@puni-monorepo/shared-records';
import { type Problem, problemsOf, repeatedIn } from './draft-problem';
import { leavesOf } from './tree-checks';

/** What is wrong with how a draft covers the intent it delivers. */
export function judgeCoverage(
  { workItems, openQuestions }: PlanDraftReply,
  { intent, basis }: AcceptedIntent,
): readonly Problem[] {
  const leaves = leavesOf(workItems);
  const numbers = workItems.map(({ number }) => number);
  const traced = leaves.flatMap(({ traces }) =>
    traces.flatMap(({ kind, id }) => (kind === 'requirement' ? [id] : [])),
  );
  const uncovered = intent.requirements.filter(
    ({ id, priority }) => priority === 'must' && !traced.includes(id),
  );
  const blocked = openQuestions.flatMap(({ question, blocks }) =>
    blocks.map((number) => ({ question, number })),
  );
  const idsOf = (entries: readonly { readonly id: string }[]) => entries.map(({ id }) => id);
  return [
    ...problemsOf(
      'uncovered-requirement',
      uncovered,
      ({ id }) => `the requirement ${id} is a must and no leaf traces it`,
    ),
    ...problemsOf(
      'untraced-leaf',
      leaves.filter(({ traces }) => traces.length === 0),
      ({ number }) => `${number} traces nothing`,
    ),
    ...unresolvedTraces(
      workItems.map(({ number, traces }) => ({ id: number, traces })),
      {
        question: basis.map(({ question }): string => question),
        constraint: idsOf(intent.constraints),
        requirement: idsOf(intent.requirements),
        decision: idsOf(intent.design.decisions),
      },
    ),
    ...problemsOf(
      'question-blocks-nothing',
      openQuestions.filter(({ blocks }) => blocks.length === 0),
      ({ question }) => `the open question "${question}" blocks no item`,
    ),
    ...problemsOf(
      'question-blocks-unknown',
      blocked.filter(({ number }) => !numbers.includes(number)),
      ({ question, number }) =>
        `the open question "${question}" blocks ${number}, which is not in the plan`,
    ),
  ];
}

/** What a disposition is of, as one text: a plan, or one of its items. */
const subjectOf = ({ path, digest }: RecordRef, workItem?: string): string =>
  `${workItem === undefined ? '' : `${workItem} of `}${path} (${digest})`;

/**
 * What is wrong with what a draft says became of the plans it replaces: each item of one that holds
 * data has one disposition, and so does each of the plans `unchecked` as a whole. Only what became
 * something names items.
 */
export function judgeDispositions(
  { workItems, dispositions }: PlanDraftReply,
  predecessors: readonly PredecessorItems[],
  unchecked: readonly RecordRef[],
): readonly Problem[] {
  const numbers = workItems.map(({ number }) => number);
  const plans = [...predecessors.map(({ ref }) => ref), ...unchecked].map((ref) => subjectOf(ref));
  const items = predecessors.flatMap(({ ref, numbers: held }) =>
    held.map((number) => subjectOf(ref, number)),
  );
  const given = dispositions.map(({ from: { ref, workItem } }) => subjectOf(ref, workItem));
  const needed = [...items, ...unchecked.map((ref) => subjectOf(ref))];
  const structured = new Set(predecessors.map(({ ref }) => subjectOf(ref)));
  const ofUnknown = dispositions.filter(({ from }) => !plans.includes(subjectOf(from.ref)));
  const ofUnknownItem = dispositions.filter(
    ({ from: { ref, workItem } }) =>
      workItem !== undefined &&
      structured.has(subjectOf(ref)) &&
      !items.includes(subjectOf(ref, workItem)),
  );
  const misnamed = dispositions.flatMap(({ from, outcome, items: named }) => {
    const what = subjectOf(from.ref, from.workItem);
    const lost = named.filter((number) => !numbers.includes(number));
    if (lost.length > 0) return [`${what} names ${lost.join(', ')}, which the plan does not have`];
    if ((outcome === 'became') === named.length > 0) return [];
    return [
      outcome === 'became' ? `${what} became nothing` : `${what} is ${outcome} and names items`,
    ];
  });
  return [
    ...problemsOf(
      'unknown-predecessor',
      ofUnknown,
      ({ from: { ref } }) => `the plan does not replace ${subjectOf(ref)}`,
    ),
    ...problemsOf(
      'unknown-predecessor-item',
      ofUnknownItem,
      ({ from: { ref, workItem } }) => `there is no ${subjectOf(ref, workItem)}`,
    ),
    ...problemsOf(
      'missing-disposition',
      needed.filter((what) => !given.includes(what)),
      (what) => `nothing says what became of ${what}`,
    ),
    ...problemsOf(
      'repeated-disposition',
      repeatedIn(given),
      (what) => `what became of ${what} is said more than once`,
    ),
    ...problemsOf('disposition-items', misnamed, (reason) => reason),
  ];
}
