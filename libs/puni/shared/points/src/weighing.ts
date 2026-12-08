import { roundedPercent, type PuniPercent } from './percent';
import { compareImportance, needsOwner, type PuniWorkflowPoint } from './point';
import { leadingOption } from './scoring';

export interface PuniWeighedPoint {
  readonly impact: PuniPercent;
  readonly chance: PuniPercent;
  readonly state: 'live' | 'settled' | 'moot';
}

export function riskOf({ impact, chance, state }: PuniWeighedPoint): number {
  return state === 'live' ? impact * (1 - chance / 100) : 0;
}

/** As a share from 0 to 1, which {@link planConfidence} gives as a percentage. */
export function shareNotAtRisk(all: readonly PuniWeighedPoint[]): number {
  const impact = all.reduce((sum, one) => sum + (one.state === 'moot' ? 0 : one.impact), 0);
  if (impact === 0) return 1;
  const risk = all.reduce((sum, one) => sum + riskOf(one), 0);
  return Math.min(1, Math.max(0, 1 - risk / impact));
}

export function orderAfterAssumed<Member>(
  members: readonly Member[],
  compare: (left: Member, right: Member) => number,
  assumedBy: (member: Member) => readonly Member[],
): readonly Member[] {
  const waiting = members.toSorted(compare);
  const ordered: Member[] = [];
  const place = (member: Member): void => {
    const at = waiting.indexOf(member);
    if (at === -1) return;
    waiting.splice(at, 1);
    for (const assumed of assumedBy(member).toSorted(compare)) place(assumed);
    ordered.push(member);
  };
  for (let next = waiting[0]; next !== undefined; next = waiting[0]) place(next);
  return ordered;
}

/** `null` is another answer. */
export interface PuniJudgedForecast {
  readonly options: readonly { readonly option: string; readonly chance: PuniPercent }[];
  readonly other: PuniPercent;
  readonly choice: string | null;
}

/** The Brier score is an error from 0 to 2 over chances taken as shares, not a percentage. */
function brierOf({ options, other, choice }: PuniJudgedForecast): number {
  const distance = (chance: number, happened: boolean) => (chance / 100 - Number(happened)) ** 2;
  return options.reduce(
    (sum, { option, chance }) => sum + distance(chance, option === choice),
    distance(other, choice === null),
  );
}

export function meanBrier(judged: readonly PuniJudgedForecast[]): {
  readonly score: number | null;
  readonly of: number;
} {
  const total = judged.reduce((sum, one) => sum + brierOf(one), 0);
  return { score: judged.length === 0 ? null : total / judged.length, of: judged.length };
}

export function countHits(judged: readonly PuniJudgedForecast[]): {
  readonly hits: number;
  readonly of: number;
} {
  const hits = judged.filter(
    ({ options, other, choice }) =>
      choice !== null && leadingOption(options, other)?.option === choice,
  );
  return { hits: hits.length, of: judged.length };
}

export interface PuniPointBlockerSettings {
  readonly impact: PuniPercent;
  readonly p: PuniPercent;
}

export function isBlockingPoint(
  point: PuniWorkflowPoint,
  { impact, p }: PuniPointBlockerSettings,
): boolean {
  if (!needsOwner(point)) return false;
  const isUnclear = point.forecast !== undefined && point.recommended === undefined;
  return isUnclear || ((point.impact ?? 0) >= impact && (point.confidence ?? 0) < p);
}

function assumedPoints(
  points: readonly PuniWorkflowPoint[],
  { assumes = [] }: PuniWorkflowPoint,
): readonly PuniWorkflowPoint[] {
  return points.filter(({ id }) => assumes.some(({ point }) => point === id));
}

/** Blockers, then by importance, then the lower id; but none before one it assumes. */
export function rankedForOwner(
  points: readonly PuniWorkflowPoint[],
  blocker: PuniPointBlockerSettings,
): readonly PuniWorkflowPoint[] {
  const waiting = points.filter(needsOwner);
  return orderAfterAssumed(
    waiting,
    (left, right) =>
      Number(isBlockingPoint(right, blocker)) - Number(isBlockingPoint(left, blocker)) ||
      compareImportance(left, right) ||
      Number(left.id.slice(2)) - Number(right.id.slice(2)),
    (point) => assumedPoints(waiting, point),
  );
}

function isMoot(point: PuniWorkflowPoint, points: readonly PuniWorkflowPoint[]): boolean {
  if (point.resolution?.outcome === 'dismissed') return true;
  return (point.assumes ?? []).some(({ point: id, option }) => {
    const resolution = points.find((other) => other.id === id)?.resolution;
    return (
      resolution !== undefined && !(resolution.outcome === 'chosen' && resolution.option === option)
    );
  });
}

/** One the run's agents decided for its owner counts as undecided, for the owner has not. */
export function planConfidence(points: readonly PuniWorkflowPoint[]): PuniPercent {
  const share = shareNotAtRisk(
    points.map((point) => ({
      impact: point.impact ?? 0,
      chance: point.confidence ?? 0,
      state: isMoot(point, points)
        ? 'moot'
        : needsOwner(point) || point.resolution?.by === 'delegate'
          ? 'live'
          : 'settled',
    })),
  );
  return roundedPercent(share);
}

/** One with none recommended is never a hit. */
export function calibratePoints(points: readonly PuniWorkflowPoint[]) {
  const answered = points.filter(
    ({ forecast, resolution }) =>
      forecast !== undefined &&
      resolution?.by === 'owner' &&
      (resolution.outcome === 'chosen' || resolution.outcome === 'other'),
  );
  const judged = answered.map(({ forecast = [], resolution }): PuniJudgedForecast => {
    const other = Math.max(0, 100 - forecast.reduce((sum, { chance }) => sum + chance, 0));
    return { options: forecast, other, choice: resolution?.option ?? null };
  });
  const hits = answered.filter(
    ({ recommended, resolution }) =>
      recommended !== undefined && resolution?.option === recommended,
  );
  return { brier: meanBrier(judged), recommended: { hits: hits.length, of: answered.length } };
}
