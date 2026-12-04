import { PlanStartInvalid, readPlan, startPlan } from '@puni-monorepo/shared-plan';
import {
  judgeIntentDocument,
  judgePlanDocument,
  planForm2Draft,
} from '@puni-monorepo/shared-records';
import { type } from 'arktype';
import { refuseCall, type Services } from '@puni-monorepo/shared-service';
import { advance } from './advance';
import type {
  FiledPlans,
  PlanLeaves,
  PlanRequirements,
  PlanRunServices,
  PlanStarted,
  PlanStartInput,
} from './contract';
import { judgeForm2 } from './form-2-checks';
import { nextOf } from './next';
import { planAdd } from './plan-add';
import { planExport } from './plan-export';

/** Starts a plan; one that `navigator plan advance` could not read is refused. */
function start({ intent: given, predecessors, ...rest }: PlanStartInput): PlanStarted {
  const intent = judgeIntentDocument(given.document);
  if ('problem' in intent) {
    return refuseCall(`${given.ref.path} holds no intent: ${intent.problem}`);
  }
  const started = startPlan({
    ...rest,
    intent: { ref: given.ref, document: intent.document },
    predecessors: predecessors.map(({ ref, document }) => {
      if (document === undefined) return { ref };
      const plan = judgePlanDocument(document);
      return 'problem' in plan
        ? refuseCall(`${ref.path} holds no plan: ${plan.problem}`)
        : { ref, document: plan.document };
    }),
  });
  const read = readPlan(JSON.parse(JSON.stringify(started)));
  if ('problem' in read) return refuseCall(`no plan can be started: ${read.problem}`);
  return { plan: read.plan, next: nextOf(read.plan, read.settings.values) };
}

/**
 * The services of a run: `navigator plan start` starts the plan of an intent, whose fitness for one
 * is the caller's to judge, over the plans it replaces. Where it cannot, it is refused.
 * `navigator plan judge` answers what `judgeForm2` finds in a drafted plan of form 2; a plan of
 * another shape is refused.
 */
export function createPlanRunServices(): PlanRunServices {
  return {
    'navigator plan start': {
      name: 'navigator plan start',
      run: ({ input }) =>
        Promise.resolve().then(() => {
          try {
            return { output: start(input) };
          } catch (caught) {
            if (caught instanceof PlanStartInvalid) return refuseCall(caught.message, caught);
            throw caught;
          }
        }),
    },
    'navigator plan judge': {
      name: 'navigator plan judge',
      run: ({ input: { plan, points, maxDays } }) =>
        Promise.resolve().then(() => {
          const read = planForm2Draft(plan);
          if (read instanceof type.errors) {
            return refuseCall(`the plan is not one of form 2: ${read.summary}`);
          }
          return { output: { problems: judgeForm2({ plan, points, reshaped: false }, maxDays) } };
        }),
    },
  };
}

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
