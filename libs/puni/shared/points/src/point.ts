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
  /**
   * The round of the run whose accepted reply made this resolution, as `S<n>` names it among the
   * run's rounds; absent for one a step of the run made with no reply, as `delegate` does.
   */
  readonly round?: string | undefined;
}

/** Whether a decided change was found in the draft whose digest is `draft`. */
export interface PuniWorkflowPointVerification {
  readonly holds: boolean;
  readonly evidence: string;
  readonly draft: string;
}

/**
 * Where a point stands, as {@link statusOf} derives it from its other fields: `open`, waiting for
 * a resolution; `reopened`, its resolution withdrawn; `decided`, resolved with nothing in the draft
 * for it yet, or nothing to change; `applied`, its change made in the draft; `verified`, a check of
 * the draft found it holds; `broken`, a check of the draft found it does not.
 */
export const pointStatusNames = [
  'open',
  'reopened',
  'decided',
  'applied',
  'verified',
  'broken',
] as const;

/** One of {@link pointStatusNames}. */
export type PuniWorkflowPointStatus = (typeof pointStatusNames)[number];

/**
 * One thing that needs a resolution. A scored point has an impact from 1 to 10 and the chance, as
 * the scorer sees it, that its owner would choose each option; `recommended` and `confidence` are
 * computed from those, and absent where the options tie or another answer leads. `reopened` says
 * why an earlier resolution no longer stands. `addedIn` is the round of the run whose accepted
 * reply first put it among the points. `status` is {@link statusOf} of it, kept so that a reader
 * need not derive it, and checked against it wherever it is kept. `draftChanges` is what was changed for the point, or
 * claimed to be, and not seen gone since, each by what it does; it outlives the resolution that asked for it.
 */
export interface PuniWorkflowPoint extends PuniWorkflowPointCandidate {
  readonly id: string;
  readonly status?: PuniWorkflowPointStatus | undefined;
  readonly addedIn?: string | undefined;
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
  readonly draftChanges?: readonly string[] | undefined;
  readonly verification?: PuniWorkflowPointVerification | undefined;
}

/**
 * The status of `point` under the draft whose digest is `draft`: a verification counts only when
 * it names that draft. Where no draft is known, as in a record of a run that kept none, the point's
 * last verification counts.
 */
export function statusOf(
  point: PuniWorkflowPoint,
  draft: string | undefined,
): PuniWorkflowPointStatus {
  const { resolution, verification, draftChanges = [] } = point;
  if (resolution === undefined) return point.reopened === undefined ? 'open' : 'reopened';
  if (verification !== undefined && (draft === undefined || verification.draft === draft)) {
    return verification.holds ? 'verified' : 'broken';
  }
  return resolution.effect === 'change' && draftChanges.length > 0 ? 'applied' : 'decided';
}

/** `points`, each with its `status` as {@link statusOf} derives it under the draft `draft`. */
export function withStatuses(
  points: readonly PuniWorkflowPoint[],
  draft: string | undefined,
): readonly PuniWorkflowPoint[] {
  return points.map((point) => {
    const status = statusOf(point, draft);
    return point.status === status ? point : { ...point, status };
  });
}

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
