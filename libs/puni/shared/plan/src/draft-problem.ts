import type { PuniDraftProblem } from '@puni-monorepo/shared-drafting';

export type PuniPlanDraftProblemCode =
  | PuniPlanNumberProblemCode
  | PuniPlanLeafProblemCode
  | PuniPlanDependencyProblemCode
  | PuniPlanStepProblemCode
  | PuniPlanLimitProblemCode
  | PuniPlanForm2ProblemCode;

export type PuniPlanNumberProblemCode =
  'malformed-number' | 'repeated-number' | 'missing-parent' | 'out-of-tree-order';

export type PuniPlanLeafProblemCode =
  | 'leaf-without-evidence'
  | 'missing-estimate'
  | 'repeated-estimate'
  | 'estimate-of-unknown-step'
  | 'negative-estimate'
  | 'estimate-order'
  | 'estimate-too-big'
  | 'leaf-too-big'
  | 'parent-estimate';

/** `related-dependency` is one on itself, an ancestor or a descendant. */
export type PuniPlanDependencyProblemCode =
  'unknown-dependency' | 'repeated-dependency' | 'related-dependency' | 'dependency-cycle';

export type PuniPlanStepProblemCode = 'step-code' | 'repeated-step-code' | 'repeated-step-title';

export type PuniPlanLimitProblemCode = 'blank-name' | 'token-count' | 'priority' | 'pert-weights';

export type PuniPlanDraftProblem = PuniDraftProblem<PuniPlanDraftProblemCode>;

export function problemsOf<Found, Code extends PuniPlanDraftProblemCode>(
  code: Code,
  found: readonly Found[],
  reason: (one: Found) => string,
): readonly PuniDraftProblem<Code>[] {
  return found.map((one) => ({ code, reason: reason(one) }));
}

export function repeatedIn(values: readonly string[]): readonly string[] {
  return [...new Set(values.filter((value, index) => values.indexOf(value) !== index))];
}

export type PuniPlanForm2ProblemCode =
  | 'point-without-options'
  | 'point-without-score'
  | 'point-forecast'
  | 'point-choice'
  | 'plan-derived'
  | 'reshaped-without-source'
  | 'replaced-without-disposition'
  | 'point-without-resolution'
  | 'unknown-point'
  | 'point-relation'
  | 'point-status'
  | 'unknown-round'
  | 'requirement-without-scenario'
  | 'requirement-without-leaf'
  | 'component-without-leaf'
  | 'repeated-id'
  | 'unresolved-trace'
  | 'leaf-without-touches'
  | 'leaf-without-tests'
  | 'leaf-without-docs'
  | 'leaf-without-result'
  | 'plan-without-review-template';
