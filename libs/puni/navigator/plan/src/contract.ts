import type { Commands } from '@puni-monorepo/shared-command';
import type {
  RecordAddLeafTypes,
  RecordAddRequest,
  RecordFiling,
} from '@puni-monorepo/shared-records';
import type { Services } from '@puni-monorepo/shared-service';
import type { Advanced, AdvanceInput } from './advance';

/** A parsed `plan add` request: the plan's title, topics and summary, and its body file. */
export type PlanAddRequest = RecordAddRequest<'navigator plan add'>;

/** A parsed `plan advance` request: the JSON text of an {@link AdvanceInput}. */
export interface AdvanceRequest {
  readonly kind: 'navigator plan advance';
  readonly input: string;
}

/** What the plan module needs from its host. */
export interface PlanRequirements {
  readonly recordFiling: RecordFiling;
}

/** The leaves of the plan group, by command path. */
export interface PlanLeaves {
  readonly 'navigator plan add': RecordAddLeafTypes<'navigator plan add'>;
  readonly 'navigator plan advance': {
    readonly request: AdvanceRequest;
    readonly input: AdvanceInput;
    readonly output: Advanced;
  };
}

/** The commands of the plan group, as the command line runs them. */
export type PlanCommands = Commands<PlanLeaves>;

/** What the plan module exports: the services of its leaves, by command path. */
export interface PlanExports {
  readonly navigatorPlanServices: Services<PlanLeaves>;
}
