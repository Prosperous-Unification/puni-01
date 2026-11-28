import type { Commands } from '@puni-monorepo/shared-command';
import type {
  RecordAddLeafTypes,
  RecordAddRequest,
  RecordFiling,
} from '@puni-monorepo/shared-records';
import type { Services } from '@puni-monorepo/shared-service';

/** A parsed `plan add` request: the plan's title, topics and summary, and its body file. */
export type PlanAddRequest = RecordAddRequest<'navigator plan add'>;

/** What the plan module needs from its host. */
export interface PlanRequirements {
  readonly recordFiling: RecordFiling;
}

/** The leaves of the plan group, by command path. */
export interface PlanLeaves {
  readonly 'navigator plan add': RecordAddLeafTypes<'navigator plan add'>;
}

/** The commands of the plan group, as the command line runs them. */
export type PlanCommands = Commands<PlanLeaves>;

/** What the plan module exports: the services of its leaves, by command path. */
export interface PlanExports {
  readonly navigatorPlanServices: Services<PlanLeaves>;
}
