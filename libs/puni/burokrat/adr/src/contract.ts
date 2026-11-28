import type { Commands } from '@puni-monorepo/shared-command';
import type {
  RecordAddLeafTypes,
  RecordAddRequest,
  RecordFiling,
} from '@puni-monorepo/shared-records';
import type { Services } from '@puni-monorepo/shared-service';

/** A parsed `adr add` request: the record's title, topics and summary, and its body file. */
export type AdrAddRequest = RecordAddRequest<'burokrat adr add'>;

/** What the adr module needs from its host. */
export interface AdrRequirements {
  readonly recordFiling: RecordFiling;
}

/** The leaves of the adr group, by command path. */
export interface AdrLeaves {
  readonly 'burokrat adr add': RecordAddLeafTypes<'burokrat adr add'>;
}

/** The commands of the adr group, as the command line runs them. */
export type AdrCommands = Commands<AdrLeaves>;

/** What the adr module exports: the services of its leaves, by command path. */
export interface AdrExports {
  readonly burokratAdrServices: Services<AdrLeaves>;
}
