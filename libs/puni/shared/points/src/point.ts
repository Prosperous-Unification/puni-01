import type { PuniPointRelation } from './relations';

/** What a point is about: something wrong, something better, a choice not made, or something unknown. */
export type PuniWorkflowPointKind = 'bug' | 'improvement' | 'decision' | 'question';

/** Whether a point of each kind must cite evidence. */
export const needsEvidence: Readonly<Record<PuniWorkflowPointKind, boolean>> = {
  bug: true,
  improvement: true,
  decision: false,
  question: false,
};

/** One way to resolve a point: what it does, what follows, whether it changes the thing judged, and whether it can be undone. */
export interface PuniWorkflowPointOption {
  readonly id: string;
  readonly text: string;
  readonly consequences: string;
  readonly effect: 'change' | 'none';
  readonly reversible: boolean;
}

/** A point as it was found, before it has an id. */
export interface PuniWorkflowPointCandidate {
  readonly kind: PuniWorkflowPointKind;
  readonly title: string;
  readonly criteria: readonly string[];
  readonly evidence: readonly string[];
  readonly options: readonly PuniWorkflowPointOption[];
}

/**
 * What was decided about a point, not that it was done: an option `chosen`, an `other` answer, the
 * point `dismissed` as wrong, `deferred` with the thing judged left as it is, or `noted`, too small
 * to act on. `rule` is puni's own settling rule; `delegate` is the run's agents, deciding for an owner
 * who delegated their decisions, until the owner's acceptance ratifies it.
 */
export interface PuniWorkflowPointResolution {
  readonly outcome: 'chosen' | 'other' | 'dismissed' | 'deferred' | 'noted';
  readonly option?: string | undefined;
  readonly text?: string | undefined;
  readonly effect: 'change' | 'none';
  /** Set when the change this replaces is in the draft and must be taken out of it. */
  readonly undo?: true | undefined;
  /** What an `undo` takes out, each by what it does, kept once it is seen gone so that it can be looked for again. */
  readonly removed?: readonly string[] | undefined;
  /** The changes the draft may hold for this point that this one replaces, each by what it does: they must be taken out. */
  readonly replaces?: readonly string[] | undefined;
  readonly reason: string;
  readonly by: 'owner' | 'rule' | 'delegate';
}

/** Whether a decided change was found in the draft whose digest is `draft`. */
export interface PuniWorkflowPointVerification {
  readonly holds: boolean;
  readonly evidence: string;
  readonly draft: string;
}

/**
 * One thing that needs a resolution. A scored point has an impact from 1 to 10 and the chance, as
 * the scorer sees it, that its owner would choose each option; `recommended` and `confidence` are
 * computed from those, and absent where the options tie or another answer leads. `reopened` says
 * why an earlier resolution no longer stands. `inDraft` is what was changed for the point, or
 * claimed to be, and not seen gone since, each by what it does; it outlives the resolution that asked for it.
 */
export interface PuniWorkflowPoint extends PuniWorkflowPointCandidate {
  readonly id: string;
  /** The options of other points that this one takes to be chosen. */
  readonly assumes?: readonly { readonly point: string; readonly option: string }[] | undefined;
  /** The relations this point holds to others: see `relationKinds`. */
  readonly relations?: readonly PuniPointRelation[] | undefined;
  readonly impact?: number | undefined;
  readonly rationale?: string | undefined;
  readonly forecast?: readonly { readonly option: string; readonly chance: number }[] | undefined;
  readonly recommended?: string | undefined;
  readonly confidence?: number | undefined;
  readonly resolution?: PuniWorkflowPointResolution | undefined;
  readonly reopened?: string | undefined;
  readonly inDraft?: readonly string[] | undefined;
  readonly verification?: PuniWorkflowPointVerification | undefined;
}

/** A rule's answer: the new value, or what is wrong with a reply, for its agent to repair. */
export type PuniRuleVerdict<Value> =
  | { readonly value: Value; readonly problem?: undefined }
  | { readonly problem: string; readonly value?: undefined };

/** Whether `point` waits for its owner. */
export function needsOwner(point: PuniWorkflowPoint): boolean {
  return point.resolution === undefined;
}

/** Whether `point` was resolved by a change that the draft with the digest `draft` was not seen to hold. */
export function isUndone(point: PuniWorkflowPoint, draft: string): boolean {
  return (
    point.resolution?.effect === 'change' &&
    !(point.verification?.holds === true && point.verification.draft === draft)
  );
}

/** Puts the most important first: by impact, then the least confident; unscored ones lead. */
export function compareImportance(
  left: Pick<PuniWorkflowPoint, 'impact' | 'confidence'>,
  right: Pick<PuniWorkflowPoint, 'impact' | 'confidence'>,
): number {
  return (
    (right.impact ?? 11) - (left.impact ?? 11) || (left.confidence ?? 0) - (right.confidence ?? 0)
  );
}

/** `points` by {@link compareImportance}, then by id. */
export function rankPoints(points: readonly PuniWorkflowPoint[]): readonly PuniWorkflowPoint[] {
  return points.toSorted(
    (left, right) =>
      compareImportance(left, right) || Number(left.id.slice(2)) - Number(right.id.slice(2)),
  );
}
