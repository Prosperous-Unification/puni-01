import { compareImportance, needsOwner, type Point } from './point';
import { leadingOption } from './scoring';

/** A thing its owner may still decide: what it weighs, and how likely its recommendation is. */
export interface Weighed {
  readonly impact: number;
  readonly chance: number;
  /** `live` while undecided; a `moot` one counts for nothing. */
  readonly state: 'live' | 'settled' | 'moot';
}

/** The impact `weighed` puts at risk: none unless it is live. */
export function riskOf({ impact, chance, state }: Weighed): number {
  return state === 'live' ? impact * (1 - chance) : 0;
}

/** The share of the impact of `all` that is not at risk; 1 when there is none. */
export function shareNotAtRisk(all: readonly Weighed[]): number {
  const impact = all.reduce((sum, one) => sum + (one.state === 'moot' ? 0 : one.impact), 0);
  if (impact === 0) return 1;
  const risk = all.reduce((sum, one) => sum + riskOf(one), 0);
  return Math.min(1, Math.max(0, 1 - risk / impact));
}

/** `members` in the order of `compare`, but each after those `assumedBy` answers for it. */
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

/** A forecast held against what the owner chose, `null` being another answer. */
export interface JudgedForecast {
  readonly options: readonly { readonly option: string; readonly chance: number }[];
  readonly other: number;
  readonly choice: string | null;
}

/** The squared distance of a forecast from what was chosen, over every option and another answer. */
function brierOf({ options, other, choice }: JudgedForecast): number {
  const distance = (chance: number, happened: boolean) => (chance - Number(happened)) ** 2;
  return options.reduce(
    (sum, { option, chance }) => sum + distance(chance, option === choice),
    distance(other, choice === null),
  );
}

/** The mean squared distance of the forecasts `judged`, `null` where there is none. */
export function meanBrier(judged: readonly JudgedForecast[]): {
  readonly score: number | null;
  readonly of: number;
} {
  const total = judged.reduce((sum, one) => sum + brierOf(one), 0);
  return { score: judged.length === 0 ? null : total / judged.length, of: judged.length };
}

/** How often the option a forecast recommends was the one chosen. */
export function countHits(judged: readonly JudgedForecast[]): {
  readonly hits: number;
  readonly of: number;
} {
  const hits = judged.filter(
    ({ options, other, choice }) =>
      choice !== null && leadingOption(options, other)?.option === choice,
  );
  return { hits: hits.length, of: judged.length };
}

/** When a point is its owner's first: from this impact, under this confidence. */
export interface BlockerSettings {
  readonly impact: number;
  readonly p: number;
}

/**
 * Whether `point` is for its owner first: undecided, and scored without a recommendation or of high
 * impact with an unlikely one.
 */
export function isBlockingPoint(point: Point, { impact, p }: BlockerSettings): boolean {
  if (!needsOwner(point)) return false;
  const isUnclear = point.forecast !== undefined && point.recommended === undefined;
  return isUnclear || ((point.impact ?? 0) >= impact && (point.confidence ?? 0) < p);
}

/** The points of `points` that `point` assumes an option of. */
function assumedPoints(points: readonly Point[], { assumes = [] }: Point): readonly Point[] {
  return points.filter(({ id }) => assumes.some(({ point }) => point === id));
}

/**
 * The undecided points in the order their owner is asked: blockers, then by importance, then the
 * lower id; but none before one it assumes.
 */
export function rankForOwner(points: readonly Point[], blocker: BlockerSettings): readonly Point[] {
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

/**
 * Whether `point` no longer applies among `points`: it was dismissed, or it assumes an option of a
 * point that was resolved without choosing that option.
 */
function isMoot(point: Point, points: readonly Point[]): boolean {
  if (point.resolution?.outcome === 'dismissed') return true;
  return (point.assumes ?? []).some(({ point: id, option }) => {
    const resolution = points.find((other) => other.id === id)?.resolution;
    return (
      resolution !== undefined && !(resolution.outcome === 'chosen' && resolution.option === option)
    );
  });
}

/**
 * The confidence of a plan with `points`: the share of their impact that is not at risk. A point
 * that no longer applies counts for nothing.
 */
export function planConfidence(points: readonly Point[]): number {
  return shareNotAtRisk(
    points.map((point) => ({
      impact: point.impact ?? 0,
      chance: point.confidence ?? 0,
      state: isMoot(point, points) ? 'moot' : needsOwner(point) ? 'live' : 'settled',
    })),
  );
}

/**
 * How good the forecasts of `points` were, over those their owner answered with an option or
 * another answer. A hit is a point whose stored `recommended` option was chosen; one with none
 * recommended is never a hit.
 */
export function calibratePoints(points: readonly Point[]) {
  const answered = points.filter(
    ({ forecast, resolution }) =>
      forecast !== undefined &&
      resolution?.by === 'owner' &&
      (resolution.outcome === 'chosen' || resolution.outcome === 'other'),
  );
  const judged = answered.map(({ forecast = [], resolution }): JudgedForecast => {
    const other = Math.max(0, 1 - forecast.reduce((sum, { chance }) => sum + chance, 0));
    return { options: forecast, other, choice: resolution?.option ?? null };
  });
  const hits = answered.filter(
    ({ recommended, resolution }) =>
      recommended !== undefined && resolution?.option === recommended,
  );
  return { brier: meanBrier(judged), recommended: { hits: hits.length, of: answered.length } };
}

/** A task still to be done, as the next one to start is picked. */
export interface WaitingTask {
  readonly id: string;
  /** The longest estimated chain of work that waits for it, itself included. */
  readonly chain: number;
  /** The chance that its time lies between its least and greatest estimate. */
  readonly confidence: number;
}

/** `tasks` in the order they are to start: the longest chain, then the least confident, then as given. */
export function rankTasks<Task extends WaitingTask>(tasks: readonly Task[]): readonly Task[] {
  return tasks.toSorted(
    (left, right) => right.chain - left.chain || left.confidence - right.confidence,
  );
}

/** The confidence below which a finished task that passed every check gets one more review. */
export const reviewAgainBelow = 0.8;

/** Whether a finished task that passed every check is reviewed once more, at this `confidence` that it did what was asked. */
export function needsAnotherReview({ confidence }: { readonly confidence: number }): boolean {
  return confidence < reviewAgainBelow;
}

/** Finished tasks, those least sure to have done what was asked first. */
export function rankFinished<Task extends { readonly confidence: number }>(
  tasks: readonly Task[],
): readonly Task[] {
  return tasks.toSorted((left, right) => left.confidence - right.confidence);
}
