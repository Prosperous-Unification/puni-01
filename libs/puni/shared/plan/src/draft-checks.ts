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
