import type { PuniRecordFiling } from '@puni-monorepo/shared-records';
import type { PuniServiceTable } from '@puni-monorepo/shared-service';
import type { PuniAdrCommandSignatures } from './contract';
import { adrAdd } from './adr-add';

/** The services of the adr group: `burokrat adr add` files the record its input describes. */
export function createAdrServices({
  recordFiling,
}: {
  readonly recordFiling: PuniRecordFiling;
}): PuniServiceTable<PuniAdrCommandSignatures> {
  return { 'burokrat adr add': recordFiling.service(adrAdd) };
}
