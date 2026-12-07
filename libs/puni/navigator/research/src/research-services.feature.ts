import type { PuniRecordFiling } from '@puni-monorepo/shared-records';
import type { PuniServiceTable } from '@puni-monorepo/shared-service';
import type { PuniResearchCommandSignatures } from './contract';
import { researchAdd } from './research-add';

export function createResearchServices({
  recordFiling,
}: {
  readonly recordFiling: PuniRecordFiling;
}): PuniServiceTable<PuniResearchCommandSignatures> {
  return { 'navigator research add': recordFiling.service(researchAdd) };
}
