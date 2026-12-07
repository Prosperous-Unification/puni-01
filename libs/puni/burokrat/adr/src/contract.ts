import type { PuniLeafCommands } from '@puni-monorepo/shared-command';
import type {
  PuniRecordAddLeafTypes,
  PuniRecordAddRequest,
  PuniRecordFiling,
} from '@puni-monorepo/shared-records';
import type { PuniLeafServices } from '@puni-monorepo/shared-service';

/** A parsed `adr add` request: the record's title, topics and summary, and its body file. */
export type PuniAdrAddRequest = PuniRecordAddRequest<'burokrat adr add'>;

/** What the adr module needs from its host. */
export interface PuniAdrRequirements {
  readonly recordFiling: PuniRecordFiling;
}

/** The leaves of the adr group, by command path. */
export interface PuniAdrLeaves {
  readonly 'burokrat adr add': PuniRecordAddLeafTypes<'burokrat adr add'>;
}

/** The commands of the adr group, as the command line runs them. */
export type PuniAdrCommands = PuniLeafCommands<PuniAdrLeaves>;

/** What the adr module exports: the services of its leaves, by command path. */
export interface PuniAdrExports {
  readonly burokratAdrServices: PuniLeafServices<PuniAdrLeaves>;
}
