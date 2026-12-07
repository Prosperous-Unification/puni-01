import type { PuniRecordFiling } from '@puni-monorepo/shared-records';
import type { PuniServiceTable } from '@puni-monorepo/shared-service';
import type { PuniResearchCommandSignatures } from './contract';
import { researchAdd } from './research-add';

/** The services of the research group: `navigator research add` files the record its input describes. */
export function createResearchServices({
  recordFiling,
}: {
  readonly recordFiling: PuniRecordFiling;
}): PuniServiceTable<PuniResearchCommandSignatures> {
  return { 'navigator research add': recordFiling.service(researchAdd) };
}
