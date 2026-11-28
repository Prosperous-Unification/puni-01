import type { RecordAddService, RecordFiling } from '@puni-monorepo/shared-records';
import { runLog } from './run-log';

/** The service `dash run log` runs: it files the record its input describes. */
export function createRunLogService({
  recordFiling,
}: {
  readonly recordFiling: RecordFiling;
}): RecordAddService {
  return recordFiling.service(runLog, 'dash run log');
}
