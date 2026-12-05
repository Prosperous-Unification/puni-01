import type { PlanDraft } from '@puni-monorepo/shared-records';
import type { Problem } from './draft-problem';
import { judgeLeaves, judgeLimits, judgeSteps } from './leaf-checks';
import { judgeDependencies, judgeNumbers, type Work } from './tree-checks';

/** What is wrong with `work`, no leaf of which may be more than `maxDays`. */
export function judgeWork(work: Work, maxDays: number): readonly Problem[] {
  return [
    ...judgeNumbers(work.workItems),
    ...judgeLeaves(work, maxDays),
    ...judgeDependencies(work.workItems),
    ...judgeSteps(work),
    ...judgeLimits(work),
  ];
}

/** What is wrong with the steps and work items of a filed `draft`, of which a leaf may be any size. */
export function judgeFiled({ workItems, ...draft }: PlanDraft): readonly Problem[] {
  const given = workItems.map(({ type, priority, ...entry }) => ({
    ...entry,
    ...(type === null ? {} : { type }),
    ...(priority === null ? {} : { priority }),
  }));
  return judgeWork({ ...draft, workItems: given }, Infinity);
}
