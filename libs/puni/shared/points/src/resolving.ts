import type { PuniValueOrProblem } from '@puni-monorepo/shared-failures';
import { pointsWith, judgeCandidates } from './finding';
import {
  isUndone,
  type PuniWorkflowPoint,
  type PuniWorkflowPointCandidate,
  type PuniWorkflowPointOption,
  type PuniWorkflowPointResolution,
} from './point';
import { percentText, type PuniPercent } from './percent';
import { proofStanding } from './proof';
import { judgeScores, idMismatch } from './scoring';
import type { ownerDecisionSchema, scoreReplySchema, verifyReplySchema } from './replies';

export interface PuniPointSettlingSettings {
  readonly resolve: 'mixed' | 'owner';
  readonly ownerAt: PuniPercent;
  readonly agentFrom: PuniPercent;
  readonly minImpact: PuniPercent;
  /** 0, when left out, notes none for its confidence; a point with no confidence is never noted for it. */
  readonly minConfidence?: PuniPercent;
}

export const defaultSettleSettings: PuniPointSettlingSettings = {
  resolve: 'mixed',
  ownerAt: 70,
  agentFrom: 70,
  minImpact: 30,
};

export function scorablePoints(points: readonly PuniWorkflowPoint[]): readonly PuniWorkflowPoint[] {
  return points.filter((point) => proofStanding(point) !== 'refuted');
}

export function scoredPoints(
  points: readonly PuniWorkflowPoint[],
  scores: (typeof scoreReplySchema.infer)['scores'],
): PuniValueOrProblem<readonly PuniWorkflowPoint[]> {
  const asked = scorablePoints(points);
  const judged = judgeScores(asked, scores);
  if (judged.problem !== undefined) return judged;
  const scoreOf = new Map(asked.map(({ id }, index) => [id, judged.value[index]]));
  return {
    value: points.map((point) => {
      const score = scoreOf.get(point.id);
      if (score === undefined) return point;
      const { impact, rationale, forecast, other, recommended, confidence } = score;
      return { ...point, impact, rationale, forecast, other, recommended, confidence };
    }),
  };
}

const optionOf = (
  point: PuniWorkflowPoint,
  id: string | undefined,
): PuniWorkflowPointOption | undefined => point.options.find((option) => option.id === id);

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
    reason: `recommended with confidence ${percentText(confidence)}, reversible, impact ${percentText(impact)}`,
    by: 'rule',
  };
}

function minorReason(
  point: PuniWorkflowPoint,
  settings: PuniPointSettlingSettings,
): string | undefined {
  const { impact = 0, confidence } = point;
  const { minImpact, ownerAt, minConfidence = 0 } = settings;
  if (impact < minImpact)
    return `its impact ${percentText(impact)} is below ${percentText(minImpact)}`;
  if (confidence !== undefined && confidence < minConfidence && impact < ownerAt) {
    return `its confidence ${percentText(confidence)} is below ${percentText(minConfidence)}, and its impact ${percentText(impact)} is below ${percentText(ownerAt)}`;
  }
  return undefined;
}

export function settledPoints(
  points: readonly PuniWorkflowPoint[],
  settings: PuniPointSettlingSettings,
): readonly PuniWorkflowPoint[] {
  return points.map((point) => {
    if (point.resolution !== undefined || point.impact === undefined) return point;
    const resolution = settlement(point, settings);
    return resolution === undefined ? point : { ...point, resolution };
  });
}

export function refutationsNoted(
  points: readonly PuniWorkflowPoint[],
): readonly PuniWorkflowPoint[] {
  return points.map((point) => {
    if (point.resolution !== undefined || proofStanding(point) !== 'refuted') return point;
    const resolution: PuniWorkflowPointResolution = {
      outcome: 'noted',
      effect: 'none',
      reason: 'every test that claims it passed, so it is refuted',
      by: 'rule',
    };
    return { ...point, resolution };
  });
}

export function recommendationsTaken(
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
      reason: `recommended with confidence ${percentText(point.confidence ?? 0)}, and no owner is asked`,
      by: 'rule',
    };
    return { ...point, resolution };
  });
}

/** The bars under which a delegate run's own decisions may stand without the owner's acceptance. */
interface PuniDelegatedAcceptBars {
  readonly ownerAt: PuniPercent;
  readonly agentFrom: PuniPercent;
}

/**
 * The ids of the points decided for the owner that keep their acceptance: every one a delegate run
 * left open or deferred, every one it chose with no impact, and every one it chose at impact `ownerAt`
 * or more with confidence below `agentFrom`. Without bars, every point decided for the owner does.
 */
export function delegatedForOwner(
  points: readonly PuniWorkflowPoint[],
  bars: PuniDelegatedAcceptBars | undefined,
): readonly string[] {
  return points.flatMap(({ id, resolution, impact, confidence = 0 }) => {
    if (resolution?.by !== 'delegate') return [];
    if (bars === undefined || resolution.outcome !== 'chosen' || impact === undefined) return [id];
    return impact >= bars.ownerAt && confidence < bars.agentFrom ? [id] : [];
  });
}

/** Nothing irreversible and nothing without a recommendation is decided for the owner. */
export function delegatedPoints(
  points: readonly PuniWorkflowPoint[],
): readonly PuniWorkflowPoint[] {
  return points.map((point): PuniWorkflowPoint => {
    if (point.resolution !== undefined) return point;
    const option = optionOf(point, point.recommended);
    const confidence = percentText(point.confidence ?? 0);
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

function changeOf(
  point: PuniWorkflowPoint,
  resolution: PuniWorkflowPointResolution | undefined,
): string | undefined {
  if (resolution?.effect !== 'change' || resolution.undo === true) return undefined;
  return resolution.text ?? optionOf(point, resolution.option)?.text;
}

/** The changes not seen gone and the one asked to replace them: a failed check does not say which is there. */
function changesIn(point: PuniWorkflowPoint): readonly string[] {
  const { draftChanges = [], resolution } = point;
  const asked = changeOf(point, resolution);
  return resolution?.replaces === undefined || asked === undefined || draftChanges.includes(asked)
    ? draftChanges
    : [...draftChanges, asked];
}

function changesOnceHeld(point: PuniWorkflowPoint): readonly string[] | undefined {
  const made = changeOf(point, point.resolution);
  return made === undefined ? undefined : [made];
}

/**
 * A point `held` keeps its resolution, and the verification the verifier denied becomes the owner's,
 * for that draft alone. A decision `said` as a reading is a delegate's; only one `said` in the owner's
 * words leaves the point `said: 'words'`.
 */
export function decidedPoints(
  points: readonly PuniWorkflowPoint[],
  decisions: readonly (typeof ownerDecisionSchema.infer)[],
): PuniValueOrProblem<readonly PuniWorkflowPoint[]> {
  const decided = new Map<string, PuniWorkflowPoint>();
  for (const { point: id, outcome, option, text, reason, said } of decisions) {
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
      by: said === 'reading' ? 'delegate' : 'owner',
    };
    decided.set(id, {
      ...point,
      resolution,
      said: said === 'words' ? said : undefined,
      reopened: undefined,
      verification: undefined,
      ...(draftChanges.length > 0 ? { draftChanges } : {}),
    });
  }
  return { value: points.map((point) => decided.get(point.id) ?? point) };
}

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

function pointsToVerify(
  points: readonly PuniWorkflowPoint[],
  digest: string,
): readonly PuniWorkflowPoint[] {
  return points.filter((point) => isUndone(point, digest));
}

export function verifiedPoints(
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
    value: pointsWith(
      checked,
      noticed.value.filter(({ title }) => !known.has(title.trim().toLowerCase())),
    ),
  };
}
