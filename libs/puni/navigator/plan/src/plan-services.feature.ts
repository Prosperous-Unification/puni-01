import { refuseCall, type Services } from '@puni-monorepo/shared-service';
import { advance } from './advance';
import type { FiledPlans, PlanLeaves, PlanRequirements } from './contract';
import { planAdd } from './plan-add';
import { planExport } from './plan-export';

/**
 * The services of the plan group. `navigator plan add` files the record its input describes.
 * `navigator plan advance` takes one reply and reads nothing; a plan, a stamp or a time it cannot use
 * is refused. `navigator plan export` is {@link planExport}.
 */
export function createPlanServices({
  recordFiling,
  filedPlans,
}: PlanRequirements & { readonly filedPlans: FiledPlans }): Services<PlanLeaves> {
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
    'navigator plan export': planExport(filedPlans),
  };
}
