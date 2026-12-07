import type { PuniRecordFiling } from '@puni-monorepo/shared-records';
import type { PuniLeafServices } from '@puni-monorepo/shared-service';
import type { PuniResearchLeaves } from './contract';
import { researchAdd } from './research-add';

/** The services of the research group: `navigator research add` files the record its input describes. */
export function createResearchServices({
  recordFiling,
}: {
  readonly recordFiling: PuniRecordFiling;
}): PuniLeafServices<PuniResearchLeaves> {
  return { 'navigator research add': recordFiling.service(researchAdd) };
}
