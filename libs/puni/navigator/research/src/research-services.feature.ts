import type { RecordFiling } from '@puni-monorepo/shared-records';
import type { Services } from '@puni-monorepo/shared-service';
import type { ResearchLeaves } from './contract';
import { researchAdd } from './research-add';

/** The services of the research group: `navigator research add` files the record its input describes. */
export function createResearchServices({
  recordFiling,
}: {
  readonly recordFiling: RecordFiling;
}): Services<ResearchLeaves> {
  return { 'navigator research add': recordFiling.service(researchAdd) };
}
