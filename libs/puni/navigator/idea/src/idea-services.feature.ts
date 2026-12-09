import type { PuniRecordFiling } from '@puni-monorepo/shared-records';
import type { PuniServiceTable } from '@puni-monorepo/shared-service';
import type { PuniIdeaCommandSignatures } from './contract';
import { ideaAdd } from './idea-add';

export function createIdeaServices({
  recordFiling,
}: {
  readonly recordFiling: PuniRecordFiling;
}): PuniServiceTable<PuniIdeaCommandSignatures> {
  return { 'navigator idea add': recordFiling.service(ideaAdd) };
}
