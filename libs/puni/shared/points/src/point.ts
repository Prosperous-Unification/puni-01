/** What a point is about: something wrong, something better, a choice not made, or something unknown. */
export type PointKind = 'bug' | 'improvement' | 'decision' | 'question';

/** Whether a point of each kind must cite evidence. */
export const needsEvidence: Readonly<Record<PointKind, boolean>> = {
  bug: true,
  improvement: true,
  decision: false,
  question: false,
};

/** One way to resolve a point: what it does, what follows, whether it changes the thing judged, and whether it can be undone. */
export interface PointOption {
  readonly id: string;
  readonly text: string;
  readonly consequences: string;
  readonly effect: 'change' | 'none';
  readonly reversible: boolean;
}

/** A point as it was found, before it has an id. */
export interface PointCandidate {
  readonly kind: PointKind;
  readonly title: string;
  readonly criteria: readonly string[];
  readonly evidence: readonly string[];
  readonly options: readonly PointOption[];
}

/**
 * What was decided about a point, not that it was done: an option `chosen`, an `other` answer, the
 * point `dismissed` as wrong, `deferred` with the thing judged left as it is, or `noted`, too small
 * to act on. `rule` is puni's own settling rule.
 */
export interface PointResolution {
  readonly outcome: 'chosen' | 'other' | 'dismissed' | 'deferred' | 'noted';
  readonly option?: string | undefined;
  readonly text?: string | undefined;
  readonly effect: 'change' | 'none';
  /** Set when the change this replaces is in the draft and must be taken out of it. */
  readonly undo?: true | undefined;
  /** The changes the draft may hold for this point that this one replaces, each by what it does: they must be taken out. */
  readonly replaces?: readonly string[] | undefined;
  readonly reason: string;
  readonly by: 'owner' | 'rule';
}

/** Whether a decided change was found in the draft whose digest is `draft`. */
export interface PointVerification {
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
export interface Point extends PointCandidate {
  readonly id: string;
  readonly impact?: number | undefined;
  readonly rationale?: string | undefined;
  readonly forecast?: readonly { readonly option: string; readonly chance: number }[] | undefined;
  readonly recommended?: string | undefined;
  readonly confidence?: number | undefined;
  readonly resolution?: PointResolution | undefined;
  readonly reopened?: string | undefined;
  readonly inDraft?: readonly string[] | undefined;
  readonly verification?: PointVerification | undefined;
}

/** A rule's answer: the new value, or what is wrong with a reply, for its agent to repair. */
export type Judged<Value> =
  | { readonly value: Value; readonly problem?: undefined }
  | { readonly problem: string; readonly value?: undefined };

/**
 * The first path of this host that `value` holds: one under `root`, where a run works, or under the
 * home directory `root` is in. `undefined` when there is none.
 */
export function hostPathIn(value: object, root: string): string | undefined {
  const home = /^(?:\/home\/[^/]+|\/Users\/[^/]+|\/root|[A-Za-z]:\\Users\\[^\\]+)/u.exec(root)?.[0];
  const texts: string[] = [];
  JSON.stringify(value, (key, held: unknown) => {
    texts.push(key);
    if (typeof held === 'string') texts.push(held);
    return held;
  });
  return [root, home].find((path) => {
    if (path === undefined || path.length < 2) return false;
    const literal = path.replaceAll(/[.*+?^${}()|[\]\\]/gu, '\\$&');
    const whole = new RegExp(`(?<![\\w.-])${literal}(?![\\w.-])`, 'u');
    return texts.some((text) => whole.test(text));
  });
}

/** Whether `point` waits for its owner. */
export function needsOwner(point: Point): boolean {
  return point.resolution === undefined;
}

/** Whether `point` was resolved by a change that the draft with the digest `draft` was not seen to hold. */
export function isUndone(point: Point, draft: string): boolean {
  return (
    point.resolution?.effect === 'change' &&
    !(point.verification?.holds === true && point.verification.draft === draft)
  );
}

/** Puts the most important first: by impact, then the least confident; unscored ones lead. */
export function compareImportance(
  left: Pick<Point, 'impact' | 'confidence'>,
  right: Pick<Point, 'impact' | 'confidence'>,
): number {
  return (
    (right.impact ?? 11) - (left.impact ?? 11) || (left.confidence ?? 0) - (right.confidence ?? 0)
  );
}

/** `points` by {@link compareImportance}, then by id. */
export function rankPoints(points: readonly Point[]): readonly Point[] {
  return points.toSorted(
    (left, right) =>
      compareImportance(left, right) || Number(left.id.slice(2)) - Number(right.id.slice(2)),
  );
}
