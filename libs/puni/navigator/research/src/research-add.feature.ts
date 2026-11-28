import type { RecordAddService, RecordFiling } from '@puni-monorepo/shared-records';
import { researchAdd } from './research-add';

/** The service `navigator research add` runs: it files the record its input describes. */
export function createResearchAddService({
  recordFiling,
}: {
  readonly recordFiling: RecordFiling;
}): RecordAddService {
  return recordFiling.service(researchAdd, 'navigator research add');
}
