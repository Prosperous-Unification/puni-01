import type { Commands } from '@puni-monorepo/shared-command';
import type {
  PlanDraft,
  RecordAddLeafTypes,
  RecordAddRequest,
  RecordFiling,
} from '@puni-monorepo/shared-records';
import type { Services } from '@puni-monorepo/shared-service';
import type { Advanced, AdvanceInput } from './advance';
import type { WbsPlan } from './wbs-plan';

/** A parsed `plan add` request: the plan's title, topics and summary, and its body file. */
export type PlanAddRequest = RecordAddRequest<'navigator plan add'>;

/** A parsed `plan advance` request: the JSON text of an {@link AdvanceInput}. */
export interface AdvanceRequest {
  readonly kind: 'navigator plan advance';
  readonly input: string;
}

/** What `plan export` writes, and from which plan. */
interface ExportOf {
  /** The plan's path in the records repository. */
  readonly path: string;
  readonly format: 'wbs-plan';
}

/** The project an export goes to. */
interface ExportTarget {
  readonly budgetFactor: number;
  readonly timezone: string;
}

/** A parsed `plan export` request. */
export interface ExportRequest extends ExportOf, ExportTarget {
  readonly kind: 'navigator plan export';
}

/** A `plan export` call's input; a figure of the project left out is that of `projectDefaults`. */
export interface ExportInput extends ExportOf, Partial<ExportTarget> {}

/** The plans of a records repository. */
export interface FiledPlans {
  /**
   * The accepted plan at `path` of the records repository found from `root`, and when it was read. A
   * path that is no plan, or a plan with no data or not accepted, is thrown as `CallRefused`; a
   * record that is not what a run files, as `CallDefective`.
   */
  read(root: string, path: string): { readonly plan: PlanDraft; readonly readAt: Date };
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
  readonly 'navigator plan export': {
    readonly request: ExportRequest;
    readonly input: ExportInput;
    readonly output: WbsPlan;
  };
}

/** The commands of the plan group, as the command line runs them. */
export type PlanCommands = Commands<PlanLeaves>;

/** What the plan module exports: the services of its leaves, by command path. */
export interface PlanExports {
  readonly navigatorPlanServices: Services<PlanLeaves>;
}
