import type { PuniLeafCommands } from '@puni-monorepo/shared-command';
import type {
  PuniRecordAddLeafTypes,
  PuniRecordAddRequest,
  PuniRecordFiling,
} from '@puni-monorepo/shared-records';
import type { PuniLeafServices } from '@puni-monorepo/shared-service';

/** A parsed `research add` request: the record's title, topics and summary, and its body file. */
export type PuniResearchAddRequest = PuniRecordAddRequest<'navigator research add'>;

/** What the research module needs from its host. */
export interface PuniResearchRequirements {
  readonly recordFiling: PuniRecordFiling;
}

/** The leaves of the research group, by command path. */
export interface PuniResearchLeaves {
  readonly 'navigator research add': PuniRecordAddLeafTypes<'navigator research add'>;
}

/** The commands of the research group, as the command line runs them. */
export type PuniResearchCommands = PuniLeafCommands<PuniResearchLeaves>;

/** What the research module exports: the services of its leaves, by command path. */
export interface PuniResearchExports {
  readonly navigatorResearchServices: PuniLeafServices<PuniResearchLeaves>;
}
