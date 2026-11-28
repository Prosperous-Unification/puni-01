import type { RecordFiling } from '@puni-monorepo/shared-records';
import type { Services } from '@puni-monorepo/shared-service';
import type { PlanLeaves } from './contract';
import { planAdd } from './plan-add';

/** The services of the plan group: `navigator plan add` files the record its input describes. */
export function createPlanServices({
  recordFiling,
}: {
  readonly recordFiling: RecordFiling;
}): Services<PlanLeaves> {
  return { 'navigator plan add': recordFiling.service(planAdd) };
}
