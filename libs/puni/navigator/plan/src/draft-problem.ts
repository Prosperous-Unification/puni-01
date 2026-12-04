import type { DraftProblem } from '@puni-monorepo/shared-drafting';

/**
 * What can be wrong with a draft. `form` is a value its document cannot keep that no other check
 * names; `record-value` is something it cannot be filed under.
 */
export type DraftCode =
  | 'form'
  | 'record-value'
  | NumberCode
  | LeafCode
  | DependencyCode
  | StepCode
  | LimitCode
  | CoverageCode
  | DispositionCode
  | FormCode;

/** What can be wrong with the numbers: each is well formed and unique, after its parent, in order. */
export type NumberCode =
  'malformed-number' | 'repeated-number' | 'missing-parent' | 'out-of-tree-order';

/** What can be wrong with a leaf or with a parent that has the estimates of one. */
export type LeafCode =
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
export type DependencyCode =
  'unknown-dependency' | 'repeated-dependency' | 'related-dependency' | 'dependency-cycle';

/** What can be wrong with the steps. */
export type StepCode = 'step-code' | 'repeated-step-code' | 'repeated-step-title';

/** What the platform would refuse. */
export type LimitCode = 'blank-name' | 'token-count' | 'priority' | 'pert-weights';

/** What can be wrong with how the plan covers its intent. */
export type CoverageCode =
  | 'uncovered-requirement'
  | 'untraced-leaf'
  | 'unresolved-reference'
  | 'question-blocks-nothing'
  | 'question-blocks-unknown';

/** What can be wrong with what became of the plans it replaces. */
export type DispositionCode =
  | 'unknown-predecessor'
  | 'unknown-predecessor-item'
  | 'missing-disposition'
  | 'repeated-disposition'
  | 'disposition-items';

/** One thing a draft must change. */
export type Problem = DraftProblem<DraftCode>;

/** The problem `code` of every one of `found`, its reason as `reason` words it. */
export function problemsOf<Found, Code extends DraftCode>(
  code: Code,
  found: readonly Found[],
  reason: (one: Found) => string,
): readonly DraftProblem<Code>[] {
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
 * replaces no plan, so nothing can have lacked what it says its source lacked.
 */
export type FormCode =
  | 'point-without-options'
  | 'point-without-score'
  | 'point-forecast'
  | 'point-choice'
  | 'plan-derived'
  | 'reshaped-without-source'
  | 'point-without-resolution'
  | 'unknown-point'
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
