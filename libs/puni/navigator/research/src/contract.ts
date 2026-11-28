import type { Command } from '@puni-monorepo/shared-command';
import type {
  RecordAddRequest,
  RecordAddService,
  RecordFiling,
} from '@puni-monorepo/shared-records';
import type { Env } from '@puni-monorepo/shared-service';

/** A parsed `research add` request: the record's title, topics and summary, and its body file. */
export type ResearchAddRequest = RecordAddRequest<'research add'>;

/** What the research module needs from its host. */
export interface ResearchRequirements {
  readonly recordFiling: RecordFiling;
  readonly serviceEnv: Env;
}

/** What the research module exports. */
export interface ResearchExports {
  readonly navigatorResearchAddCommand: Command<ResearchAddRequest>;
  /** The service `navigator research add` runs, as the SDK calls it. */
  readonly navigatorResearchAddService: RecordAddService;
}
