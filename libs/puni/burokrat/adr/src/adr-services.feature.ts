import type { PuniRecordFiling } from '@puni-monorepo/shared-records';
import type { PuniLeafServices } from '@puni-monorepo/shared-service';
import type { PuniAdrLeaves } from './contract';
import { adrAdd } from './adr-add';

/** The services of the adr group: `burokrat adr add` files the record its input describes. */
export function createAdrServices({
  recordFiling,
}: {
  readonly recordFiling: PuniRecordFiling;
}): PuniLeafServices<PuniAdrLeaves> {
  return { 'burokrat adr add': recordFiling.service(adrAdd) };
}
