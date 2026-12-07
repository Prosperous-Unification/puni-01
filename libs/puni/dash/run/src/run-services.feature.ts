import type { PuniRecordFiling } from '@puni-monorepo/shared-records';
import type { PuniServiceTable } from '@puni-monorepo/shared-service';
import type { PuniDashRunCommandSignatures } from './contract';
import { runLog } from './run-log';

/** The services of the run group: `dash run log` files the record its input describes. */
export function createRunServices({
  recordFiling,
}: {
  readonly recordFiling: PuniRecordFiling;
}): PuniServiceTable<PuniDashRunCommandSignatures> {
  return { 'dash run log': recordFiling.service(runLog) };
}
