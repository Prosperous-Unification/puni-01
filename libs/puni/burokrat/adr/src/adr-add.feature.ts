import type { RecordAddService, RecordFiling } from '@puni-monorepo/shared-records';
import { adrAdd } from './adr-add';

/** The service `burokrat adr add` runs: it files the record its input describes. */
export function createAdrAddService({
  recordFiling,
}: {
  readonly recordFiling: RecordFiling;
}): RecordAddService {
  return recordFiling.service(adrAdd, 'burokrat adr add');
}
