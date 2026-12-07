import type { PuniCommandBindingTable } from '@puni-monorepo/shared-command';
import type { PuniDecisionReach, PuniPlanDraftProblem } from '@puni-monorepo/shared-plan';
import type {
  PuniPlanForm2,
  PuniPlanForm2Draft,
  PuniRecordAddCommandSignature,
  PuniRecordAddRequest,
  PuniRecordFiling,
} from '@puni-monorepo/shared-records';
import type { PuniService, PuniServiceTable } from '@puni-monorepo/shared-service';
import type { PuniExportedPlan, PuniWbsPlan } from './wbs-plan';

/** A parsed `plan add` request: the plan's title, topics and summary, and its body file. */
export type PuniPlanAddRequest = PuniRecordAddRequest<'navigator plan add'>;

/** What `plan export` writes, and from which plan. */
interface ExportOf {
  /** The plan's path in the records repository. */
  readonly path: string;
  readonly format: 'wbs-plan';
}

/** A `plan impact` call's input: the plan, by its path, the point changed and the option it would take. */
export interface PuniPlanImpactInput {
  readonly path: string;
  readonly point: string;
  /** Left out, the point's resolution is withdrawn. */
  readonly option?: string | undefined;
}

/** A parsed `plan impact` request. */
export interface PuniPlanImpactRequest extends PuniPlanImpactInput {
  readonly kind: 'navigator plan impact';
  readonly json: boolean;
}

/** The project an export goes to. */
interface ExportTarget {
  readonly budgetFactor: number;
  readonly timezone: string;
}

/** A parsed `plan export` request. */
export interface PuniPlanExportRequest extends ExportOf, ExportTarget {
  readonly kind: 'navigator plan export';
}

/** A `plan export` call's input; a figure of the project left out is that of `projectDefaults`. */
export interface PuniPlanExportInput extends ExportOf, Partial<ExportTarget> {}

/** The plans of a records repository, as its remote has them. */
export interface PuniFiledPlansResource {
  /**
   * The accepted plan at `path` of the remote of the records repository found from `root`, and when
   * it was read. A
   * path that is no plan, or a plan with no data or not accepted, is thrown as `PuniServiceCallRefused`; a
   * record that is not what a run files, as `PuniServiceCallDefective`.
   */
  read(root: string, path: string): { readonly plan: PuniExportedPlan; readonly readAt: Date };
  /**
   * The plan of form 2 at `path` of the same remote, with its work and points, whatever its
   * outcome. A path that is no current plan of form 2, or one that holds no work, is thrown as
   * `PuniServiceCallRefused`; a record that does not read, as `PuniServiceCallDefective`.
   */
  readForm2(root: string, path: string): PuniFiledForm2;
}

/** The work and points of a filed plan of form 2. */
export interface PuniFiledForm2 {
  readonly plan: PuniPlanForm2Draft;
  readonly points: PuniPlanForm2['points'];
}

/** What the plan module needs from its host. */
export interface PuniPlanRequirements {
  readonly recordFiling: PuniRecordFiling;
}

/** The command signatures of the plan group, by command path: `add` files a plan, `export` writes it for the WBS platform, and `impact` shows what changing one of its decisions reaches. */
export interface PuniPlanCommandSignatures {
  readonly 'navigator plan add': PuniRecordAddCommandSignature<'navigator plan add'>;
  readonly 'navigator plan export': {
    readonly request: PuniPlanExportRequest;
    readonly input: PuniPlanExportInput;
    readonly output: PuniWbsPlan;
  };
  readonly 'navigator plan impact': {
    readonly request: PuniPlanImpactRequest;
    readonly input: PuniPlanImpactInput;
    readonly output: PuniDecisionReach;
  };
}

/** The commands of the plan group, as the command line runs them. */
export type PuniPlanCommandBindings = PuniCommandBindingTable<PuniPlanCommandSignatures>;

/**
 * A drafted plan of form 2, its points and the plans it replaces, judged as `judgeForm2` judges a
 * filed one, no leaf over `maxDays`.
 */
export interface PuniPlanJudgeInput {
  readonly plan: PuniPlanForm2Draft;
  readonly points: PuniPlanForm2['points'];
  readonly maxDays: number;
  /** The current plans the plan replaces, whose work its dispositions must each account for. */
  readonly replaces?: PuniPlanForm2['replaces'];
}

/**
 * What the service only workflows call takes and answers; it is no command. `navigator plan judge`
 * answers what is wrong with a plan of form 2.
 */
export interface PuniPlanWorkflowOperations {
  readonly 'navigator plan judge': {
    readonly input: PuniPlanJudgeInput;
    readonly output: { readonly problems: readonly PuniPlanDraftProblem[] };
  };
}

/** The services of {@link PuniPlanWorkflowOperations}, by path. */
export type PuniPlanRunServices = {
  readonly [Path in keyof PuniPlanWorkflowOperations]: PuniService<
    PuniPlanWorkflowOperations[Path]['input'],
    PuniPlanWorkflowOperations[Path]['output']
  >;
};

/** What the plan module exports: the services of its commands and of runs, by path. */
export interface PuniPlanExports {
  readonly navigatorPlanRunServices: PuniPlanRunServices;
  readonly navigatorPlanServices: PuniServiceTable<PuniPlanCommandSignatures>;
}
