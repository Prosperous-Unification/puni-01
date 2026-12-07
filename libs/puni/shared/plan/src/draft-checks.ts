import type { PuniPlanDraft } from '@puni-monorepo/shared-records';
import type { PuniPlanDraftProblem } from './draft-problem';
import { judgeLeaves, judgeLimits, judgeSteps } from './leaf-checks';
import { judgeDependencies, judgeNumbers, type PuniPlanDraftWork } from './tree-checks';

export function judgeWork(
  work: PuniPlanDraftWork,
  maxDays: number,
): readonly PuniPlanDraftProblem[] {
  return [
    ...judgeNumbers(work.workItems),
    ...judgeLeaves(work, maxDays),
    ...judgeDependencies(work.workItems),
    ...judgeSteps(work),
    ...judgeLimits(work),
  ];
}

export function judgeFiled({
  workItems,
  ...draft
}: PuniPlanDraft): readonly PuniPlanDraftProblem[] {
  const given = workItems.map(({ type, priority, ...entry }) => ({
    ...entry,
    ...(type === null ? {} : { type }),
    ...(priority === null ? {} : { priority }),
  }));
  return judgeWork({ ...draft, workItems: given }, Infinity);
}
