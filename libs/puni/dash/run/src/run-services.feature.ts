import type { PuniRecordFiling } from '@puni-monorepo/shared-records';
import type { PuniServiceTable } from '@puni-monorepo/shared-service';
import type { PuniDashRunCommandSignatures } from './contract';
import { runLog } from './run-log';

export function createRunServices({
  recordFiling,
}: {
  readonly recordFiling: PuniRecordFiling;
}): PuniServiceTable<PuniDashRunCommandSignatures> {
  return { 'dash run log': recordFiling.service(runLog) };
}
