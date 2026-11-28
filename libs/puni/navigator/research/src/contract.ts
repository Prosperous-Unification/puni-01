import type { Commands } from '@puni-monorepo/shared-command';
import type {
  RecordAddLeafTypes,
  RecordAddRequest,
  RecordFiling,
} from '@puni-monorepo/shared-records';
import type { Services } from '@puni-monorepo/shared-service';

/** A parsed `research add` request: the record's title, topics and summary, and its body file. */
export type ResearchAddRequest = RecordAddRequest<'navigator research add'>;

/** What the research module needs from its host. */
export interface ResearchRequirements {
  readonly recordFiling: RecordFiling;
}

/** The leaves of the research group, by command path. */
export interface ResearchLeaves {
  readonly 'navigator research add': RecordAddLeafTypes<'navigator research add'>;
}

/** The commands of the research group, as the command line runs them. */
export type ResearchCommands = Commands<ResearchLeaves>;

/** What the research module exports: the services of its leaves, by command path. */
export interface ResearchExports {
  readonly navigatorResearchServices: Services<ResearchLeaves>;
}
