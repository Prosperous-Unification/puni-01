import type { PuniCommandBindingTable } from '@puni-monorepo/shared-command';
import type {
  PuniRecordAddCommandSignature,
  PuniRecordAddRequest,
  PuniRecordFiling,
} from '@puni-monorepo/shared-records';
import type { PuniServiceTable } from '@puni-monorepo/shared-service';

/** A parsed `adr add` request: the record's title, topics and summary, and its body file. */
export type PuniAdrAddRequest = PuniRecordAddRequest<'burokrat adr add'>;

/** What the adr module needs from its host. */
export interface PuniAdrRequirements {
  readonly recordFiling: PuniRecordFiling;
}

/** The command signatures of the adr group, by command path. */
export interface PuniAdrCommandSignatures {
  readonly 'burokrat adr add': PuniRecordAddCommandSignature<'burokrat adr add'>;
}

/** The commands of the adr group, as the command line runs them. */
export type PuniAdrCommandBindings = PuniCommandBindingTable<PuniAdrCommandSignatures>;

/** What the adr module exports: the services of its commands, by command path. */
export interface PuniAdrExports {
  readonly burokratAdrServices: PuniServiceTable<PuniAdrCommandSignatures>;
}
