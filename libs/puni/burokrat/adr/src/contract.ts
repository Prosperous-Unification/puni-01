import type { PuniCommandBindingTable } from '@puni-monorepo/shared-command';
import type {
  PuniRecordAddCommandSignature,
  PuniRecordAddRequest,
  PuniRecordFiling,
} from '@puni-monorepo/shared-records';
import type { PuniServiceTable } from '@puni-monorepo/shared-service';

export type PuniAdrAddRequest = PuniRecordAddRequest<'burokrat adr add'>;

export interface PuniAdrRequirements {
  readonly recordFiling: PuniRecordFiling;
}

export interface PuniAdrCommandSignatures {
  readonly 'burokrat adr add': PuniRecordAddCommandSignature<'burokrat adr add'>;
}

export type PuniAdrCommandBindings = PuniCommandBindingTable<PuniAdrCommandSignatures>;

export interface PuniAdrExports {
  readonly burokratAdrServices: PuniServiceTable<PuniAdrCommandSignatures>;
}
