import type { RecordAddService, RecordFiling } from '@puni-monorepo/shared-records';
import { planAdd } from './plan-add';

/** The service `navigator plan add` runs: it files the record its input describes. */
export function createPlanAddService({
  recordFiling,
}: {
  readonly recordFiling: RecordFiling;
}): RecordAddService {
  return recordFiling.service(planAdd, 'navigator plan add');
}
