import type { RecordFiling } from '@puni-monorepo/shared-records';
import { refuseCall, type Services } from '@puni-monorepo/shared-service';
import { advance } from './advance';
import type { PlanLeaves } from './contract';
import { planAdd } from './plan-add';

/**
 * The services of the plan group. `navigator plan add` files the record its input describes.
 * `navigator plan advance` takes one reply and reads nothing; a plan, a stamp or a time it cannot use
 * is refused.
 */
export function createPlanServices({
  recordFiling,
}: {
  readonly recordFiling: RecordFiling;
}): Services<PlanLeaves> {
  return {
    'navigator plan add': recordFiling.service(planAdd),
    'navigator plan advance': {
      name: 'navigator plan advance',
      run: ({ input }) =>
        Promise.resolve().then(() => {
          const answer = advance(input);
          return answer.kind === 'fault' ? refuseCall(answer.reason) : { output: answer };
        }),
    },
  };
}
