import type { PuniPercent } from './percent';
import type { PuniPointProof } from './proof';
import type { PuniPointRelation } from './relations';

export type PuniWorkflowPointKind = 'bug' | 'improvement' | 'decision' | 'question';

export const needsEvidence: Readonly<Record<PuniWorkflowPointKind, boolean>> = {
  bug: true,
  improvement: true,
  decision: false,
  question: false,
};

export interface PuniWorkflowPointOption {
  readonly id: string;
  readonly text: string;
  readonly consequences: string;
  readonly effect: 'change' | 'none';
  readonly reversible: boolean;
}

/** A point as a finder proposes it; a bug's `proof` is the tests that claim it or why none can. */
export interface PuniWorkflowPointCandidate {
  readonly kind: PuniWorkflowPointKind;
  readonly title: string;
  readonly criteria: readonly string[];
  readonly evidence: readonly string[];
  readonly options: readonly PuniWorkflowPointOption[];
  readonly proof?: PuniPointProof | undefined;
}

export function pointOptionsProblem({
  kind,
  options,
}: Pick<PuniWorkflowPointCandidate, 'kind' | 'options'>): string | undefined {
  const minimum = kind === 'question' ? 0 : 2;
  if (options.length < minimum || options.length > 5)
    return minimum === 0 ? 'can name at most 5 options' : 'needs 2 to 5 options';
  if (new Set(options.map(({ id }) => id)).size !== options.length) return 'repeats an option id';
  return undefined;
}

/** `delegate` is the run's agents deciding for an owner who delegated, or reading the owner's words: the owner's acceptance ratifies it, unless the settings' `autonomy.accept` bars let a waiver stand for it. */
export interface PuniWorkflowPointResolution {
  readonly outcome: 'chosen' | 'other' | 'dismissed' | 'deferred' | 'noted';
  readonly option?: string | undefined;
  readonly text?: string | undefined;
  readonly effect: 'change' | 'none';
  readonly undo?: true | undefined;
  /** Kept once seen gone, so that it can be looked for again. */
  readonly removed?: readonly string[] | undefined;
  readonly replaces?: readonly string[] | undefined;
  readonly reason: string;
  readonly by: 'owner' | 'rule' | 'delegate';
  /** As `S<n>`; absent for one a step made with no reply, as `delegate` does. */
  readonly round?: string | undefined;
}

interface PuniWorkflowPointVerification {
  readonly holds: boolean;
  readonly evidence: string;
  readonly draft: string;
}

/** `decided`: nothing in the draft for it yet; `applied`: changed in the draft; `verified`/`broken`: a check of the draft. */
export const pointStatusNames = [
  'open',
  'reopened',
  'decided',
  'applied',
  'verified',
  'broken',
] as const;

export type PuniWorkflowPointStatus = (typeof pointStatusNames)[number];

/** Carries the weight for another answer when scored; {@link statusOf} checks its stored status. */
export interface PuniWorkflowPoint extends PuniWorkflowPointCandidate {
  readonly id: string;
  readonly status?: PuniWorkflowPointStatus | undefined;
  readonly addedIn?: string | undefined;
  readonly assumes?: readonly { readonly point: string; readonly option: string }[] | undefined;
  readonly relations?: readonly PuniPointRelation[] | undefined;
  readonly impact?: PuniPercent | undefined;
  readonly rationale?: string | undefined;
  readonly forecast?:
    readonly { readonly option: string; readonly chance: PuniPercent }[] | undefined;
  readonly other?: PuniPercent | undefined;
  readonly recommended?: string | undefined;
  readonly confidence?: PuniPercent | undefined;
  readonly resolution?: PuniWorkflowPointResolution | undefined;
  /** Beside the resolution, whose filed schema is closed: the owner resolved it in their own words. */
  readonly said?: 'words' | undefined;
  readonly reopened?: string | undefined;
  readonly draftChanges?: readonly string[] | undefined;
  readonly verification?: PuniWorkflowPointVerification | undefined;
}

/** A verification counts only when it names `draft`; with no draft known, the last one counts. */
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

const isKeptAs = (
  point: PuniWorkflowPoint,
  status: PuniWorkflowPointStatus,
): point is PuniWorkflowPoint & { readonly status: PuniWorkflowPointStatus } =>
  point.status === status;

export function withStatuses(
  points: readonly PuniWorkflowPoint[],
  draft: string | undefined,
): readonly (PuniWorkflowPoint & { readonly status: PuniWorkflowPointStatus })[] {
  return points.map((point) => {
    const status = statusOf(point, draft);
    return isKeptAs(point, status) ? point : { ...point, status };
  });
}

export function needsOwner(point: PuniWorkflowPoint): boolean {
  return point.resolution === undefined;
}

export function isUndone(point: PuniWorkflowPoint, draft: string): boolean {
  return (
    point.resolution?.effect === 'change' &&
    !(point.verification?.holds === true && point.verification.draft === draft)
  );
}

/** An unscored point ranks above every scored one. */
export function compareImportance(
  left: Pick<PuniWorkflowPoint, 'impact' | 'confidence'>,
  right: Pick<PuniWorkflowPoint, 'impact' | 'confidence'>,
): number {
  return (
    (right.impact ?? 101) - (left.impact ?? 101) || (left.confidence ?? 0) - (right.confidence ?? 0)
  );
}

export function rankedPoints(points: readonly PuniWorkflowPoint[]): readonly PuniWorkflowPoint[] {
  return points.toSorted(
    (left, right) =>
      compareImportance(left, right) || Number(left.id.slice(2)) - Number(right.id.slice(2)),
  );
}
