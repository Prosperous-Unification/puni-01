import type { PuniCommandBindingTable } from '@puni-monorepo/shared-command';
import type { PuniDecisionReach, PuniPlanDraftProblem } from '@puni-monorepo/shared-plan';
import type { PuniWorkflowPoint } from '@puni-monorepo/shared-points';
import type {
  PuniPlanForm2,
  PuniPlanForm2Draft,
  PuniRecordAddCommandSignature,
  PuniRecordAddRequest,
  PuniRecordFiling,
} from '@puni-monorepo/shared-records';
import type { PuniServiceTable } from '@puni-monorepo/shared-service';
import type { PuniExportedPlan, PuniWbsPlan } from './wbs-plan';

export type PuniPlanAddRequest = PuniRecordAddRequest<'navigator plan add'>;

interface ExportOf {
  readonly path: string;
  readonly format: 'wbs-plan';
}

export interface PuniPlanImpactInput {
  readonly path: string;
  readonly point: string;
  /** Left out, the point's resolution is withdrawn. */
  readonly option?: string | undefined;
}

export interface PuniPlanImpactRequest extends PuniPlanImpactInput {
  readonly kind: 'navigator plan impact';
  readonly json: boolean;
}

interface ExportTarget {
  readonly budgetFactor: number;
  readonly timezone: string;
}

export interface PuniPlanExportRequest extends ExportOf, ExportTarget {
  readonly kind: 'navigator plan export';
}

/** A figure of the project left out is that of `projectDefaults`. */
export interface PuniPlanExportInput extends ExportOf, Partial<ExportTarget> {}

export interface PuniFiledPlansResource {
  read(root: string, path: string): { readonly plan: PuniExportedPlan; readonly readAt: Date };
  readForm2(root: string, path: string): PuniFiledForm2;
}

export interface PuniFiledForm2 {
  readonly plan: PuniPlanForm2Draft;
  readonly points: PuniPlanForm2['points'];
}

export interface PuniPlanRequirements {
  readonly recordFiling: PuniRecordFiling;
}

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

export type PuniPlanCommandBindings = PuniCommandBindingTable<PuniPlanCommandSignatures>;

export interface PuniPlanJudgeInput {
  readonly plan: PuniPlanForm2Draft;
  /** As the run holds them, whose statuses it keeps only once it files the plan. */
  readonly points: readonly PuniWorkflowPoint[];
  readonly maxDays: number;
  /** Its dispositions must each account for their work. */
  readonly replaces?: PuniPlanForm2['replaces'];
}

export interface PuniPlanWorkflowOperations {
  readonly 'navigator plan judge': {
    readonly input: PuniPlanJudgeInput;
    readonly output: { readonly problems: readonly PuniPlanDraftProblem[] };
  };
}

export interface PuniPlanExports {
  readonly navigatorPlanRunServices: PuniServiceTable<PuniPlanWorkflowOperations>;
  readonly navigatorPlanServices: PuniServiceTable<PuniPlanCommandSignatures>;
}
