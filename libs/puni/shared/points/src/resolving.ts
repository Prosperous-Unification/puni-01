import { addPoints, judgeCandidates } from './finding';
import {
  isUndone,
  type Judged,
  needsOwner,
  type Point,
  type PointCandidate,
  type PointOption,
  type PointResolution,
} from './point';
import type { ownerDecision, scoreReply, verifyReply } from './replies';

/** Who settles what: see {@link settlePoints}. */
export interface SettleSettings {
  readonly resolve: 'mixed' | 'owner';
  /** The impact from which a point is always its owner's. */
  readonly ownerAt: number;
  /** The confidence below which a point is its owner's. */
  readonly agentFrom: number;
  /** The impact below which a point is only noted. */
  readonly minImpact: number;
}

/** The settings a workflow settles points with unless told otherwise. */
export const defaultSettleSettings: SettleSettings = {
  resolve: 'mixed',
  ownerAt: 7,
  agentFrom: 0.7,
  minImpact: 3,
};

/** Why the ids `named` are not exactly `expected`, each once, or `undefined`. */
function mismatch(
  named: readonly string[],
  expected: readonly string[],
  what: string,
): string | undefined {
  const repeated = named.find((id, index) => named.indexOf(id) !== index);
  if (repeated !== undefined) return `${what} names ${repeated} more than once`;
  const unknown = named.find((id) => !expected.includes(id));
  if (unknown !== undefined) return `${what} names ${unknown}, which it was not asked about`;
  const missing = expected.find((id) => !named.includes(id));
  return missing === undefined ? undefined : `${what} leaves out ${missing}`;
}

/** `points` with the scorer's impacts and weights, and what follows from them. */
export function scorePoints(
  points: readonly Point[],
  scores: (typeof scoreReply.infer)['scores'],
): Judged<readonly Point[]> {
  const ids = points.map(({ id }) => id);
  const problem = mismatch(
    scores.map(({ point }) => point),
    ids,
    'the scores',
  );
  if (problem !== undefined) return { problem };
  const scored: Point[] = [];
  for (const point of points) {
    const score = scores.find((entry) => entry.point === point.id);
    if (score === undefined) return { problem: `the scores leave out ${point.id}` };
    if (score.rationale.trim() === '') return { problem: `the rationale of ${point.id} is blank` };
    if (score.impact < 1 || score.impact > 10) {
      return { problem: `the impact of ${point.id} must be from 1 to 10` };
    }
    const wrong = mismatch(
      score.weights.map(({ option }) => option),
      point.options.map(({ id }) => id),
      `the weights of ${point.id}`,
    );
    if (wrong !== undefined) return { problem: wrong };
    const weights = [...score.weights.map(({ weight }) => weight), score.other];
    if (weights.some((weight) => weight < 0)) {
      return { problem: `a weight of ${point.id} is below 0` };
    }
    const total = weights.reduce((sum, weight) => sum + weight, 0);
    if (total === 0) return { problem: `the weights of ${point.id} are all 0` };
    const forecast = score.weights.map(({ option, weight }) => ({
      option,
      chance: weight / total,
    }));
    const best = Math.max(...weights);
    const leaders = score.weights.filter(({ weight }) => weight === best);
    const [leader] = leaders;
    const decided = leader !== undefined && leaders.length === 1 && score.other < best;
    scored.push({
      ...point,
      impact: score.impact,
      rationale: score.rationale,
      forecast,
      ...(decided ? { recommended: leader.option, confidence: best / total } : {}),
    });
  }
  return { value: scored };
}

const optionOf = (point: Point, id: string | undefined): PointOption | undefined =>
  point.options.find((option) => option.id === id);

/** How the rules settle the scored, unresolved `point`, or `undefined` when it is its owner's. */
function settlement(point: Point, settings: SettleSettings): PointResolution | undefined {
  const { impact = 0, confidence = 0 } = point;
  const noted: PointResolution = {
    outcome: 'noted',
    effect: 'none',
    reason: `its impact ${String(impact)} is below ${String(settings.minImpact)}`,
    by: 'rule',
  };
  const isSmall = impact < settings.minImpact;
  if (settings.resolve === 'owner') return isSmall ? noted : undefined;
  const option = optionOf(point, point.recommended);
  if (option === undefined || !option.reversible) return undefined;
  if (isSmall) return noted;
  if (impact >= settings.ownerAt || confidence < settings.agentFrom) return undefined;
  return {
    outcome: 'chosen',
    option: option.id,
    effect: option.effect,
    reason: `recommended with confidence ${confidence.toFixed(2)}, reversible, impact ${String(impact)}`,
    by: 'rule',
  };
}

/**
 * `points` with the rules' resolutions. Under `mixed`, a point without a recommendation, one
 * whose recommendation cannot be undone stay their owner's; of the rest, small ones are noted, one
 * of high impact and one of low confidence stay their owner's, and the others take the
 * recommendation. Under
 * `owner`, all but the small ones stay their owner's.
 */
export function settlePoints(points: readonly Point[], settings: SettleSettings): readonly Point[] {
  return points.map((point) => {
    if (point.resolution !== undefined || point.impact === undefined) return point;
    const resolution = settlement(point, settings);
    return resolution === undefined ? point : { ...point, resolution };
  });
}

/** Whether a change made for `point` is in the draft: it was seen there, or taking it out was not. */
function changeIsIn({ resolution, verification }: Point): boolean {
  if (resolution?.effect !== 'change') return false;
  return resolution.undo === true ? verification?.holds !== true : verification?.holds === true;
}

/**
 * `points` with the owner's decisions, which replace any resolution. One that changes nothing, of a
 * point whose change is already in the draft, asks for that change to be taken out.
 */
export function decidePoints(
  points: readonly Point[],
  decisions: readonly (typeof ownerDecision.infer)[],
): Judged<readonly Point[]> {
  const resolutions = new Map<string, PointResolution>();
  for (const { point: id, outcome, option, text, reason } of decisions) {
    const point = points.find((candidate) => candidate.id === id);
    if (point === undefined) return { problem: `there is no point ${id}` };
    if (resolutions.has(id)) return { problem: `${id} is decided more than once` };
    const chosen = optionOf(point, option);
    if (outcome === 'chosen' && chosen === undefined) {
      return { problem: `${id} has no option ${option ?? ''}` };
    }
    if (outcome === 'other' && (text ?? '').trim() === '') {
      return { problem: `${id} is resolved by another answer and the text is missing` };
    }
    const effect =
      outcome === 'other' ? 'change' : outcome === 'chosen' ? (chosen?.effect ?? 'none') : 'none';
    const undo = effect === 'none' && changeIsIn(point);
    resolutions.set(id, {
      outcome,
      ...(outcome === 'chosen' ? { option } : {}),
      ...(outcome === 'other' ? { text } : {}),
      effect: undo ? 'change' : effect,
      ...(undo ? { undo } : {}),
      reason,
      by: 'owner',
    });
  }
  return {
    value: points.map((point) => {
      const resolution = resolutions.get(point.id);
      return resolution === undefined
        ? point
        : { ...point, resolution, reopened: undefined, verification: undefined };
    }),
  };
}

/** `points` after an applier's claims about every decided change not yet in the draft `before`: one it cannot make is reopened for its owner. */
export function claimApplied(
  points: readonly Point[],
  before: string,
  claims: {
    readonly applied: readonly { readonly point: string; readonly at: string }[];
    readonly cannot: readonly { readonly point: string; readonly why: string }[];
  },
): Judged<readonly Point[]> {
  const problem = mismatch(
    [...claims.applied, ...claims.cannot].map(({ point }) => point),
    points.filter((point) => isUndone(point, before)).map(({ id }) => id),
    'the reply',
  );
  if (problem !== undefined) return { problem };
  return {
    value: points.map((point) => {
      const cannot = claims.cannot.find((entry) => entry.point === point.id);
      return cannot === undefined
        ? point
        : { ...point, resolution: undefined, verification: undefined, reopened: cannot.why };
    }),
  };
}

/** The points whose decided change a verifier must look for in the draft `digest`. */
export function pointsToVerify(points: readonly Point[], digest: string): readonly Point[] {
  return points.filter((point) => isUndone(point, digest));
}

/** `points` after a verifier's checks of the draft `digest`, with what it noticed added unscored for the owner. */
export function verifyPoints(
  points: readonly Point[],
  digest: string,
  reply: {
    readonly checks: (typeof verifyReply.infer)['checks'];
    readonly noticed: readonly PointCandidate[];
  },
  criteria: readonly string[],
): Judged<readonly Point[]> {
  const problem = mismatch(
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
          verification: { holds: check.holds, evidence: check.evidence, draft: digest },
        };
  });
  const known = new Set(points.filter(needsOwner).map(({ title }) => title.trim().toLowerCase()));
  return {
    value: addPoints(
      checked,
      noticed.value.filter(({ title }) => !known.has(title.trim().toLowerCase())),
    ),
  };
}
