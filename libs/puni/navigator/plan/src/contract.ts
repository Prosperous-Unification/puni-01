import type { Command } from '@puni-monorepo/shared-command';
import type {
  RecordAddRequest,
  RecordAddService,
  RecordFiling,
} from '@puni-monorepo/shared-records';
import type { Env } from '@puni-monorepo/shared-service';

/** A parsed `plan add` request: the plan's title, topics and summary, and its body file. */
export type PlanAddRequest = RecordAddRequest<'plan add'>;

/** What the plan module needs from its host. */
export interface PlanRequirements {
  readonly recordFiling: RecordFiling;
  readonly serviceEnv: Env;
}

/** What the plan module exports. */
export interface PlanExports {
  readonly navigatorPlanAddCommand: Command<PlanAddRequest>;
  /** The service `navigator plan add` runs, as the SDK calls it. */
  readonly navigatorPlanAddService: RecordAddService;
}
