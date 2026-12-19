import { judgeForm2 } from '@puni-monorepo/shared-plan';
import { planForm2DraftSchema } from '@puni-monorepo/shared-records';
import { type } from 'arktype';
import { refuseCall, type PuniServiceTable } from '@puni-monorepo/shared-service';
import type {
  PuniFiledPlansResource,
  PuniPlanCommandSignatures,
  PuniPlanRequirements,
  PuniPlanWorkflowOperations,
} from './contract';
import { planAdd } from './plan-add';
import { createPlanExportService } from './plan-export';
import { createPlanImpactService } from './plan-impact';

export function createPlanRunServices(): PuniServiceTable<PuniPlanWorkflowOperations> {
  return {
    'navigator plan judge': {
      name: 'navigator plan judge',
      run: ({ input: { plan, points, maxDays, replaces = [] } }) =>
        Promise.resolve().then(() => {
          const read = planForm2DraftSchema(plan);
          if (read instanceof type.errors) {
            return refuseCall(`the plan is not one of form 2: ${read.summary}`);
          }
          return {
            output: {
              problems: judgeForm2(
                { plan, points, reshaped: false, replaces },
                maxDays,
                'executable',
              ),
            },
          };
        }),
    },
  };
}

export function createPlanServices({
  recordFiling,
  filedPlans,
}: PuniPlanRequirements & {
  readonly filedPlans: PuniFiledPlansResource;
}): PuniServiceTable<PuniPlanCommandSignatures> {
  return {
    'navigator plan add': recordFiling.service(planAdd),
    'navigator plan export': createPlanExportService(filedPlans),
    'navigator plan impact': createPlanImpactService(filedPlans),
  };
}
