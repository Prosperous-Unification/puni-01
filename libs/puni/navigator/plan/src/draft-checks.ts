import type { Plan, PlanDraftReply } from '@puni-monorepo/shared-plan';
import { judgePlanDraft, judgeRecordValues, type PlanDraft } from '@puni-monorepo/shared-records';
import { judgeCoverage, judgeDispositions } from './coverage-checks';
import { type Problem, problemsOf } from './draft-problem';
import { judgeLeaves, judgeLimits, judgeSteps } from './leaf-checks';
import { judgeDependencies, judgeNumbers } from './tree-checks';

/** `reply` in the shape its document keeps: a type or priority left out is none. */
function storedShape(reply: PlanDraftReply) {
  return {
    ...reply,
    workItems: reply.workItems.map((entry) => ({
      ...entry,
      type: entry.type ?? null,
      priority: entry.priority ?? null,
    })),
  };
}

/** `reply` as a draft its document can keep, or everything wrong with it. */
export function judgeDraft(
  reply: PlanDraftReply,
  { intent, predecessors, document }: Plan,
  maxDays: number,
): { readonly draft: PlanDraft } | { readonly problems: readonly Problem[] } {
  const named = judgeRecordValues('plan', reply.record);
  const judged = judgePlanDraft(storedShape(reply));
  const problems: readonly Problem[] = [
    ...problemsOf('record-value', 'problems' in named ? named.problems : [], (why) => why),
    ...judgeNumbers(reply.workItems),
    ...judgeLeaves(reply, maxDays),
    ...judgeDependencies(reply.workItems),
    ...judgeSteps(reply),
    ...judgeLimits(reply),
    ...judgeCoverage(reply, intent),
    ...judgeDispositions(reply, predecessors, document.unchecked),
  ];
  if (problems.length > 0 || 'problems' in named) return { problems };
  if ('problem' in judged) return { problems: [{ code: 'form', reason: judged.problem }] };
  return { draft: { ...judged.draft, record: named.record } };
}
