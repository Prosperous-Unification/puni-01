import { refuseCall, type PuniService, serviceOf } from '@puni-monorepo/shared-service';
import type { PuniPlanExportInput, PuniFiledPlansResource } from './contract';
import { type PuniWbsPlan, wbsPlanOf } from './wbs-plan';
import { mostBudgetFactor, projectDefaults } from './wbs-plan-defaults';

function isTimezone(zone: string): boolean {
  return Intl.supportedValuesOf('timeZone').includes(zone);
}

export function createPlanExportService(
  filedPlans: PuniFiledPlansResource,
): PuniService<PuniPlanExportInput, PuniWbsPlan> {
  return serviceOf('navigator plan export', (root, { path, ...target }) => {
    const { budgetFactor = projectDefaults.budgetFactor, timezone = projectDefaults.timezone } =
      target;
    if (!(budgetFactor > 0 && budgetFactor <= mostBudgetFactor)) {
      const form = `above 0 and at most ${String(mostBudgetFactor)}`;
      return refuseCall(`the budget factor ${String(budgetFactor)} is not a number ${form}`);
    }
    if (!isTimezone(timezone)) return refuseCall(`${timezone} is not an IANA time zone`);
    const { plan, readAt } = filedPlans.read(root, path);
    return wbsPlanOf(plan, { budgetFactor, timezone, exportedAt: readAt });
  });
}
