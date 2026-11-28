import type { RecordFiling } from '@puni-monorepo/shared-records';
import type { Services } from '@puni-monorepo/shared-service';
import type { AdrLeaves } from './contract';
import { adrAdd } from './adr-add';

/** The services of the adr group: `burokrat adr add` files the record its input describes. */
export function createAdrServices({
  recordFiling,
}: {
  readonly recordFiling: RecordFiling;
}): Services<AdrLeaves> {
  return { 'burokrat adr add': recordFiling.service(adrAdd) };
}
