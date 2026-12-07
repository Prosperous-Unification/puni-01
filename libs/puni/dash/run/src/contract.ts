import type { PuniLeafCommands } from '@puni-monorepo/shared-command';
import type {
  PuniRecordAddLeafTypes,
  PuniRecordAddRequest,
  PuniRecordFiling,
} from '@puni-monorepo/shared-records';
import type { PuniLeafServices } from '@puni-monorepo/shared-service';

/** A parsed `run log` request: the run's title, topics and summary, and its body file. */
export type PuniRunLogRequest = PuniRecordAddRequest<'dash run log'>;

/** What the run module needs from its host. */
export interface PuniRunRequirements {
  readonly recordFiling: PuniRecordFiling;
}

/** The leaves of the run group, by command path. */
export interface PuniRunLeaves {
  readonly 'dash run log': PuniRecordAddLeafTypes<'dash run log'>;
}

/** The commands of the run group, as the command line runs them. */
export type PuniRunCommands = PuniLeafCommands<PuniRunLeaves>;

/** What the run module exports: the services of its leaves, by command path. */
export interface PuniRunExports {
  readonly dashRunServices: PuniLeafServices<PuniRunLeaves>;
}
