import type { RecordFiling } from '@puni-monorepo/shared-records';
import type { Services } from '@puni-monorepo/shared-service';
import type { RunLeaves } from './contract';
import { runLog } from './run-log';

/** The services of the run group: `dash run log` files the record its input describes. */
export function createRunServices({
  recordFiling,
}: {
  readonly recordFiling: RecordFiling;
}): Services<RunLeaves> {
  return { 'dash run log': recordFiling.service(runLog) };
}
