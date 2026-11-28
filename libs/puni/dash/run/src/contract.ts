import type { Command } from '@puni-monorepo/shared-command';
import type {
  RecordAddRequest,
  RecordAddService,
  RecordFiling,
} from '@puni-monorepo/shared-records';
import type { Env } from '@puni-monorepo/shared-service';

/** A parsed `run log` request: the run's title, topics and summary, and its body file. */
export type RunLogRequest = RecordAddRequest<'run log'>;

/** What the run module needs from its host. */
export interface RunRequirements {
  readonly recordFiling: RecordFiling;
  readonly serviceEnv: Env;
}

/** What the run module exports. */
export interface RunExports {
  readonly dashRunLogCommand: Command<RunLogRequest>;
  /** The service `dash run log` runs, as the SDK calls it. */
  readonly dashRunLogService: RecordAddService;
}
