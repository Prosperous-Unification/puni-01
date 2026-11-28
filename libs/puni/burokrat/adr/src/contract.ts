import type { Command } from '@puni-monorepo/shared-command';
import type {
  RecordAddRequest,
  RecordAddService,
  RecordFiling,
} from '@puni-monorepo/shared-records';
import type { Env } from '@puni-monorepo/shared-service';

/** A parsed `adr add` request: the record's title, topics and summary, and its body file. */
export type AdrAddRequest = RecordAddRequest<'adr add'>;

/** What the adr module needs from its host. */
export interface AdrRequirements {
  readonly recordFiling: RecordFiling;
  readonly serviceEnv: Env;
}

/** What the adr module exports. */
export interface AdrExports {
  readonly burokratAdrAddCommand: Command<AdrAddRequest>;
  /** The service `burokrat adr add` runs, as the SDK calls it. */
  readonly burokratAdrAddService: RecordAddService;
}
