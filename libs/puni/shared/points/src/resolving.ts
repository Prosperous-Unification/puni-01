import type { PuniValueOrProblem } from '@puni-monorepo/shared-failures';
import { addPoints, judgeCandidates } from './finding';
import {
  isUndone,
  type PuniWorkflowPoint,
  type PuniWorkflowPointCandidate,
  type PuniWorkflowPointOption,
  type PuniWorkflowPointResolution,
} from './point';
import { judgeScores, idMismatch } from './scoring';
import type { ownerDecisionSchema, scoreReplySchema, verifyReplySchema } from './replies';

/** Who settles what: see {@link settlePoints}. */
export interface PuniPointSettlingSettings {
  readonly resolve: 'mixed' | 'owner';
  /** The impact from which a point is always its owner's. */
  readonly ownerAt: number;
  /** The confidence below which a point is its owner's. */
  readonly agentFrom: number;
  /** The impact below which a point is only noted. */
  readonly minImpact: number;
  /**
   * The confidence below which a point under `ownerAt` is only noted, as too unsure to act on; 0,
   * the meaning when left out, notes none for its confidence. A point with no confidence is never
   * noted for it.
   */
  readonly minConfidence?: number;
}

/** The settings a workflow settles points with unless told otherwise. */
export const defaultSettleSettings: PuniPointSettlingSettings = {
  resolve: 'mixed',
  ownerAt: 7,
  agentFrom: 0.7,
  minImpact: 3,
};

/** `points` with the scorer's impacts and weights, and what follows from them. */
export function scorePoints(
  points: readonly PuniWorkflowPoint[],
  scores: (typeof scoreReplySchema.infer)['scores'],
): PuniValueOrProblem<readonly PuniWorkflowPoint[]> {
  const judged = judgeScores(points, scores);
  if (judged.problem !== undefined) return judged;
  return {
    value: points.map((point, index) => {
      const score = judged.value[index];
      if (score === undefined) return point;
      const { impact, rationale, forecast, recommended, confidence } = score;
      return { ...point, impact, rationale, forecast, recommended, confidence };
    }),
  };
}

const optionOf = (
  point: PuniWorkflowPoint,
  id: string | undefined,
): PuniWorkflowPointOption | undefined => point.options.find((option) => option.id === id);

/** How the rules settle the scored, unresolved `point`, or `undefined` when it is its owner's. */
function settlement(
  point: PuniWorkflowPoint,
  settings: PuniPointSettlingSettings,
): PuniWorkflowPointResolution | undefined {
  const { impact = 0, confidence = 0 } = point;
  const noted = minorReason(point, settings);
  const minor: PuniWorkflowPointResolution | undefined =
    noted === undefined
      ? undefined
      : { outcome: 'noted', effect: 'none', reason: noted, by: 'rule' };
  if (settings.resolve === 'owner') return minor;
  const option = optionOf(point, point.recommended);
  if (option === undefined || !option.reversible) return undefined;
  if (minor !== undefined) return minor;
  if (impact >= settings.ownerAt || confidence < settings.agentFrom) return undefined;
  return {
    outcome: 'chosen',
    option: option.id,
    effect: option.effect,
    reason: `recommended with confidence ${confidence.toFixed(2)}, reversible, impact ${String(impact)}`,
    by: 'rule',
  };
}

/** Why the scored `point` is only noted: its impact is under `minImpact`, or it is under `ownerAt` and its confidence is under `minConfidence`. */
function minorReason(
  point: PuniWorkflowPoint,
  settings: PuniPointSettlingSettings,
): string | undefined {
  const { impact = 0, confidence } = point;
  const { minImpact, ownerAt, minConfidence = 0 } = settings;
  if (impact < minImpact) return `its impact ${String(impact)} is below ${String(minImpact)}`;
  if (confidence !== undefined && confidence < minConfidence && impact < ownerAt) {
    return `its confidence ${confidence.toFixed(2)} is below ${String(minConfidence)}, and its impact ${String(impact)} is below ${String(ownerAt)}`;
  }
  return undefined;
}

/**
 * `points` with the rules' resolutions. Under `mixed`, a point without a recommendation, one
 * whose recommendation cannot be undone stay their owner's; of the rest, minor ones (see
 * {@link PuniPointSettlingSettings}) are noted, one of high impact and one of low confidence stay their
 * owner's, and the others take the recommendation. Under `owner`, all but the minor ones stay
 * their owner's.
 */
export function settlePoints(
  points: readonly PuniWorkflowPoint[],
  settings: PuniPointSettlingSettings,
): readonly PuniWorkflowPoint[] {
  return points.map((point) => {
    if (point.resolution !== undefined || point.impact === undefined) return point;
    const resolution = settlement(point, settings);
    return resolution === undefined ? point : { ...point, resolution };
  });
}

/**
 * `points` with every recommendation taken, however great its impact and whether or not it can be
 * undone: nobody is asked. A point without a recommendation stays open, as does a reopened one, whose
 * change could not be made.
 */
export function takeRecommendations(
  points: readonly PuniWorkflowPoint[],
): readonly PuniWorkflowPoint[] {
  return points.map((point) => {
    const option = optionOf(point, point.recommended);
    if (point.resolution !== undefined || point.reopened !== undefined || option === undefined) {
      return point;
    }
    const resolution: PuniWorkflowPointResolution = {
      outcome: 'chosen',
      option: option.id,
      effect: option.effect,
      reason: `recommended with confidence ${(point.confidence ?? 0).toFixed(2)}, and no owner is asked`,
      by: 'rule',
    };
    return { ...point, resolution };
  });
}

/**
 * `points` with what the run's agents decide for an owner who delegated their decisions: each point
 * waiting for its owner takes its recommendation where that can be undone, and is otherwise
 * deferred, the thing it judges left as it is, so that nothing irreversible and nothing without a
 * recommendation is decided for the owner. A reopened point, whose change could not be made or
 * whose ground was decided anew, is deferred too. Each resolution is `by: 'delegate'`, for the owner's review to ratify.
 */
export function delegatePoints(points: readonly PuniWorkflowPoint[]): readonly PuniWorkflowPoint[] {
  return points.map((point): PuniWorkflowPoint => {
    if (point.resolution !== undefined) return point;
    const option = optionOf(point, point.recommended);
    const confidence = (point.confidence ?? 0).toFixed(2);
    const resolution: PuniWorkflowPointResolution =
      point.reopened === undefined && option?.reversible === true
        ? {
            outcome: 'chosen',
            option: option.id,
            effect: option.effect,
            reason: `recommended with confidence ${confidence} and reversible, decided for the owner, who delegated`,
            by: 'delegate',
          }
        : {
            outcome: 'deferred',
            effect: 'none',
            reason:
              point.reopened !== undefined
                ? `open again (${point.reopened}); left for the owner, who delegated`
                : option === undefined
                  ? 'no option is recommended; left for the owner, who delegated'
                  : `the recommended ${option.id} cannot be undone; left for the owner, who delegated`,
            by: 'delegate',
          };
    return { ...point, resolution };
  });
}

/** What the change `resolution` asks of `point` does, or `undefined` when it adds none. */
function changeOf(
  point: PuniWorkflowPoint,
  resolution: PuniWorkflowPointResolution | undefined,
): string | undefined {
  if (resolution?.effect !== 'change' || resolution.undo === true) return undefined;
  return resolution.text ?? optionOf(point, resolution.option)?.text;
}

/**
 * What the draft may hold for `point`: the changes not seen gone, and the one asked to replace some
 * of them, since a check that failed does not say which of the two is there.
 */
function changesIn(point: PuniWorkflowPoint): readonly string[] {
  const { draftChanges = [], resolution } = point;
  const asked = changeOf(point, resolution);
  return resolution?.replaces === undefined || asked === undefined || draftChanges.includes(asked)
    ? draftChanges
    : [...draftChanges, asked];
}

/** What the draft holds for `point` once its resolution was seen to hold. */
function changesOnceHeld(point: PuniWorkflowPoint): readonly string[] | undefined {
  const made = changeOf(point, point.resolution);
  return made === undefined ? undefined : [made];
}

/**
 * `points` with the owner's decisions, which replace any resolution. Where a change for the point is
 * in the draft, a decision that changes nothing asks for it to be taken out, and one that changes
 * something else replaces it. A point `held` keeps its resolution, and its verification of the
 * draft the verifier denied becomes the owner's: it holds, for that draft alone, with the owner's
 * reason as its evidence.
 */
export function decidePoints(
  points: readonly PuniWorkflowPoint[],
  decisions: readonly (typeof ownerDecisionSchema.infer)[],
): PuniValueOrProblem<readonly PuniWorkflowPoint[]> {
  const decided = new Map<string, PuniWorkflowPoint>();
  for (const { point: id, outcome, option, text, reason } of decisions) {
    const point = points.find((candidate) => candidate.id === id);
    if (point === undefined) return { problem: `there is no point ${id}` };
    if (decided.has(id)) return { problem: `${id} is decided more than once` };
    if (outcome === 'held') {
      const { resolution, verification } = point;
      if (resolution?.effect !== 'change' || verification?.holds !== false) {
        return {
          problem: `${id} can be held as the draft is only where a verifier found its change missing`,
        };
      }
      decided.set(id, {
        ...point,
        verification: {
          holds: true,
          evidence: `its owner holds the draft as it is: ${reason}`,
          draft: verification.draft,
        },
      });
      continue;
    }
    const chosen = optionOf(point, option);
    if (outcome === 'chosen' && chosen === undefined) {
      return { problem: `${id} has no option ${option ?? ''}` };
    }
    if (outcome === 'other' && (text ?? '').trim() === '') {
      return { problem: `${id} is resolved by another answer and the text is missing` };
    }
    const effect =
      outcome === 'other' ? 'change' : outcome === 'chosen' ? (chosen?.effect ?? 'none') : 'none';
    const draftChanges = changesIn(point);
    const undo = effect === 'none' && draftChanges.length > 0;
    const asked = outcome === 'other' ? text : chosen?.text;
    const replaces = effect === 'change' ? draftChanges.filter((change) => change !== asked) : [];
    const resolution: PuniWorkflowPointResolution = {
      outcome,
      ...(outcome === 'chosen' ? { option } : {}),
      ...(outcome === 'other' ? { text } : {}),
      effect: undo ? 'change' : effect,
      ...(undo ? { undo, removed: draftChanges } : {}),
      ...(replaces.length > 0 ? { replaces } : {}),
      reason,
      by: 'owner',
    };
    decided.set(id, {
      ...point,
      resolution,
      reopened: undefined,
      verification: undefined,
      ...(draftChanges.length > 0 ? { draftChanges } : {}),
    });
  }
  return { value: points.map((point) => decided.get(point.id) ?? point) };
}

/**
 * `points` after an applier's claims about every decided change not yet in the draft `before`: one it
 * cannot make is reopened for its owner, and one it claims may be in the draft until it is seen gone.
 */
export function claimApplied(
  points: readonly PuniWorkflowPoint[],
  before: string,
  claims: {
    readonly applied: readonly { readonly point: string; readonly at: string }[];
    readonly cannot: readonly { readonly point: string; readonly why: string }[];
  },
): PuniValueOrProblem<readonly PuniWorkflowPoint[]> {
  const problem = idMismatch(
    [...claims.applied, ...claims.cannot].map(({ point }) => point),
    points.filter((point) => isUndone(point, before)).map(({ id }) => id),
    'the reply',
  );
  if (problem !== undefined) return { problem };
  return {
    value: points.map((point) => {
      const cannot = claims.cannot.find((entry) => entry.point === point.id);
      if (cannot !== undefined) {
        return { ...point, resolution: undefined, verification: undefined, reopened: cannot.why };
      }
      const made = claims.applied.some((entry) => entry.point === point.id)
        ? changeOf(point, point.resolution)
        : undefined;
      const { draftChanges = [] } = point;
      return made === undefined || draftChanges.includes(made)
        ? point
        : { ...point, draftChanges: [...draftChanges, made] };
    }),
  };
}

/** The points whose decided change a verifier must look for in the draft `digest`. */
export function pointsToVerify(
  points: readonly PuniWorkflowPoint[],
  digest: string,
): readonly PuniWorkflowPoint[] {
  return points.filter((point) => isUndone(point, digest));
}

/** `points` after a verifier's checks of the draft `digest`, with what it noticed added unscored for the owner. */
export function verifyPoints(
  points: readonly PuniWorkflowPoint[],
  digest: string,
  reply: {
    readonly checks: (typeof verifyReplySchema.infer)['checks'];
    readonly noticed: readonly PuniWorkflowPointCandidate[];
  },
  criteria: readonly string[],
): PuniValueOrProblem<readonly PuniWorkflowPoint[]> {
  const problem = idMismatch(
    reply.checks.map(({ point }) => point),
    pointsToVerify(points, digest).map(({ id }) => id),
    'the checks',
  );
  if (problem !== undefined) return { problem };
  const noticed = judgeCandidates(reply.noticed, criteria);
  if (noticed.problem !== undefined) return { problem: noticed.problem };
  const checked = points.map((point) => {
    const check = reply.checks.find((entry) => entry.point === point.id);
    return check === undefined
      ? point
      : {
          ...point,
          ...(check.holds ? { draftChanges: changesOnceHeld(point) } : {}),
          verification: { holds: check.holds, evidence: check.evidence, draft: digest },
        };
  });
  const known = new Set(points.map(({ title }) => title.trim().toLowerCase()));
  return {
    value: addPoints(
      checked,
      noticed.value.filter(({ title }) => !known.has(title.trim().toLowerCase())),
    ),
  };
}
