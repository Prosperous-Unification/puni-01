import type { Commands } from '@puni-monorepo/shared-command';
import type {
  RecordAddLeafTypes,
  RecordAddRequest,
  RecordFiling,
} from '@puni-monorepo/shared-records';
import type { Services } from '@puni-monorepo/shared-service';

/** A parsed `run log` request: the run's title, topics and summary, and its body file. */
export type RunLogRequest = RecordAddRequest<'dash run log'>;

/** What the run module needs from its host. */
export interface RunRequirements {
  readonly recordFiling: RecordFiling;
}

/** The leaves of the run group, by command path. */
export interface RunLeaves {
  readonly 'dash run log': RecordAddLeafTypes<'dash run log'>;
}

/** The commands of the run group, as the command line runs them. */
export type RunCommands = Commands<RunLeaves>;

/** What the run module exports: the services of its leaves, by command path. */
export interface RunExports {
  readonly dashRunServices: Services<RunLeaves>;
}
