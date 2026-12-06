import type { Commands } from '@puni-monorepo/shared-command';
import type { Problem } from '@puni-monorepo/shared-plan';
import type {
  PlanForm2,
  PlanForm2Draft,
  RecordAddLeafTypes,
  RecordAddRequest,
  RecordFiling,
} from '@puni-monorepo/shared-records';
import type { Service, Services } from '@puni-monorepo/shared-service';
import type { ExportedPlan, WbsPlan } from './wbs-plan';

/** A parsed `plan add` request: the plan's title, topics and summary, and its body file. */
export type PlanAddRequest = RecordAddRequest<'navigator plan add'>;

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

/** The plans of a records repository, as its remote has them. */
export interface FiledPlans {
  /**
   * The accepted plan at `path` of the remote of the records repository found from `root`, and when
   * it was read. A
   * path that is no plan, or a plan with no data or not accepted, is thrown as `CallRefused`; a
   * record that is not what a run files, as `CallDefective`.
   */
  read(root: string, path: string): { readonly plan: ExportedPlan; readonly readAt: Date };
}

/** What the plan module needs from its host. */
export interface PlanRequirements {
  readonly recordFiling: RecordFiling;
}

/** The leaves of the plan group, by command path. */
export interface PlanLeaves {
  readonly 'navigator plan add': RecordAddLeafTypes<'navigator plan add'>;
  readonly 'navigator plan export': {
    readonly request: ExportRequest;
    readonly input: ExportInput;
    readonly output: WbsPlan;
  };
}

/** The commands of the plan group, as the command line runs them. */
export type PlanCommands = Commands<PlanLeaves>;

/**
 * A drafted plan of form 2, its points and the plans it replaces, judged as `judgeForm2` judges a
 * filed one, no leaf over `maxDays`.
 */
export interface PlanJudgeInput {
  readonly plan: PlanForm2Draft;
  readonly points: PlanForm2['points'];
  readonly maxDays: number;
  /** The current plans the plan replaces, whose work its dispositions must each account for. */
  readonly replaces?: PlanForm2['replaces'];
}

/**
 * What the service only workflows call takes and answers; it is no command. `navigator plan judge`
 * answers what is wrong with a plan of form 2.
 */
export interface PlanOperations {
  readonly 'navigator plan judge': {
    readonly input: PlanJudgeInput;
    readonly output: { readonly problems: readonly Problem[] };
  };
}

/** The services of {@link PlanOperations}, by path. */
export type PlanRunServices = {
  readonly [Path in keyof PlanOperations]: Service<
    PlanOperations[Path]['input'],
    PlanOperations[Path]['output']
  >;
};

/** What the plan module exports: the services of its leaves and of runs, by path. */
export interface PlanExports {
  readonly navigatorPlanRunServices: PlanRunServices;
  readonly navigatorPlanServices: Services<PlanLeaves>;
}
