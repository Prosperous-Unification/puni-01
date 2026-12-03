import type { Commands } from '@puni-monorepo/shared-command';
import type {
  PlanDraft,
  PlanStatus,
  PlanStatusChanged,
  RecordAddLeafTypes,
  RecordAddRequest,
  RecordFiling,
  RecordRef,
} from '@puni-monorepo/shared-records';
import type { Service, Services } from '@puni-monorepo/shared-service';
import type { Plan, PlanStart } from '@puni-monorepo/shared-plan';
import type { Advanced, AdvanceInput } from './advance';
import type { PlanNext } from './next';
import type { WbsPlan } from './wbs-plan';

/** A parsed `plan add` request: the plan's title, topics and summary, and its body file. */
export type PlanAddRequest = RecordAddRequest<'navigator plan add'> & {
  readonly status?: PlanStatus | undefined;
};

/** A `plan status` call's input: a plan, by its path or its name, and the status it is to have. */
export interface PlanStatusInput {
  readonly plan: string;
  readonly status: PlanStatus;
}

/** A parsed `plan status` request. */
export interface PlanStatusRequest extends PlanStatusInput {
  readonly kind: 'navigator plan status';
}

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

/** The plans of a records repository, as its remote has them. */
export interface FiledPlans {
  /**
   * The accepted plan at `path` of the remote of the records repository found from `root`, and when
   * it was read. A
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
  readonly 'navigator plan add': Omit<RecordAddLeafTypes<'navigator plan add'>, 'request'> & {
    readonly request: PlanAddRequest;
  };
  readonly 'navigator plan status': {
    readonly request: PlanStatusRequest;
    readonly input: PlanStatusInput;
    readonly output: PlanStatusChanged;
  };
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

/** A record as it was read, and the document it holds; none where it holds no data. */
interface HeldRecord {
  readonly ref: RecordRef;
  readonly document?: unknown;
}

/** What a plan is started from: an intent that allows one and the plans it replaces, as their records hold them. */
export interface PlanStartInput extends Pick<PlanStart, 'revision' | 'run' | 'settings'> {
  readonly intent: HeldRecord;
  readonly predecessors: readonly HeldRecord[];
}

/** A new plan, and what its first node is shown. */
export interface PlanStarted {
  readonly plan: Plan;
  readonly next: PlanNext;
}

/** What the service that starts a plan takes and answers. Only workflows call it; it is no command. */
export interface PlanOperations {
  readonly 'navigator plan start': {
    readonly input: PlanStartInput;
    readonly output: PlanStarted;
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
