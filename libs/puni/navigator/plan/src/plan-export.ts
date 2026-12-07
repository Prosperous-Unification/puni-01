import { refuseCall, type PuniService, serviceOf } from '@puni-monorepo/shared-service';
import type { PuniPlanExportInput, PuniFiledPlansResource } from './contract';
import { type PuniWbsPlan, wbsPlanOf } from './wbs-plan';
import { mostBudgetFactor, projectDefaults } from './wbs-plan-defaults';

/** Whether the platform takes `zone` for a time zone, as its runtime lists them. */
function isTimezone(zone: string): boolean {
  return Intl.supportedValuesOf('timeZone').includes(zone);
}

/**
 * The service of `navigator plan export`: the import file of one of `filedPlans`. It writes
 * nothing; a factor or a zone the platform would not take is refused.
 */
export function planExport(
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
