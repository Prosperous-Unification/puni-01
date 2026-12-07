import type { PuniDraftProblem } from '@puni-monorepo/shared-drafting';

/** What can be wrong with the work of a plan. */
export type PuniPlanDraftProblemCode =
  | PuniPlanNumberProblemCode
  | PuniPlanLeafProblemCode
  | PuniPlanDependencyProblemCode
  | PuniPlanStepProblemCode
  | PuniPlanLimitProblemCode
  | PuniPlanForm2ProblemCode;

/** What can be wrong with the numbers: each is well formed and unique, after its parent, in order. */
export type PuniPlanNumberProblemCode =
  'malformed-number' | 'repeated-number' | 'missing-parent' | 'out-of-tree-order';

/** What can be wrong with a leaf or with a parent that has the estimates of one. */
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

/** What can be wrong with a dependency. `related-dependency` is one on itself, an ancestor or a descendant. */
export type PuniPlanDependencyProblemCode =
  'unknown-dependency' | 'repeated-dependency' | 'related-dependency' | 'dependency-cycle';

/** What can be wrong with the steps. */
export type PuniPlanStepProblemCode = 'step-code' | 'repeated-step-code' | 'repeated-step-title';

/** What the platform would refuse. */
export type PuniPlanLimitProblemCode = 'blank-name' | 'token-count' | 'priority' | 'pert-weights';

/** One thing a draft must change. */
export type PuniPlanDraftProblem = PuniDraftProblem<PuniPlanDraftProblemCode>;

/** The problem `code` of every one of `found`, its reason as `reason` words it. */
export function problemsOf<Found, Code extends PuniPlanDraftProblemCode>(
  code: Code,
  found: readonly Found[],
  reason: (one: Found) => string,
): readonly PuniDraftProblem<Code>[] {
  return found.map((one) => ({ code, reason: reason(one) }));
}

/** The values that are in `values` more than once, each once. */
export function repeatedIn(values: readonly string[]): readonly string[] {
  return [...new Set(values.filter((value, index) => values.indexOf(value) !== index))];
}

/**
 * What can be wrong with the points, design, tests and documentation of a plan of form 2.
 * `point-forecast` is a forecast whose chances add to more than 1, or whose recommendation or
 * confidence is not what its chances make; `point-choice` is a chosen option the point does not
 * offer, or an effect other than that option's; `plan-derived` is a confidence or calibration of
 * the plan other than what its points make; `reshaped-without-source` is a reshaped plan that
 * replaces no plan, so nothing can have lacked what it says its source lacked;
 * `replaced-without-disposition` is a plan it replaces that no disposition comes from;
 * `point-relation` is a relation a point holds that names what is not there, or an option its kind
 * does not take; `point-status` is a status a point keeps that is not what its other fields make it,
 * as `statusOf` of the points library derives it under the plan's draft; `unknown-round` is a round
 * a point names, as added or resolved in, that the plan's rounds do not hold.
 */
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
