import type { PuniValueOrProblem } from '@puni-monorepo/shared-failures';
import { isPercent, type PuniPercent } from './percent';
import { pointOptionsProblem, type PuniWorkflowPoint, type PuniWorkflowPointOption } from './point';
import type { scoreReplySchema } from './replies';

export interface PuniScorablePoint {
  readonly id: string;
  readonly options: readonly Pick<PuniWorkflowPointOption, 'id'>[];
}

/**
 * Its chances are the weights the scorer gave, which with `other` add to 100. `recommended` and
 * `confidence` are absent where the options tie or another answer is at least as likely.
 */
export interface PuniPointScore {
  readonly impact: PuniPercent;
  readonly rationale: string;
  readonly forecast: readonly { readonly option: string; readonly chance: PuniPercent }[];
  readonly other: PuniPercent;
  readonly recommended?: string;
  readonly confidence?: PuniPercent;
}

export function idMismatch(
  named: readonly string[],
  expected: readonly string[],
  what: string,
): string | undefined {
  const repeated = named.find((id, index) => named.indexOf(id) !== index);
  if (repeated !== undefined) return `${what} names ${repeated} more than once`;
  const repeatedExpected = expected.find((id, index) => expected.indexOf(id) !== index);
  if (repeatedExpected !== undefined)
    return what + ' has duplicate requested id ' + repeatedExpected;
  const unknown = named.find((id) => !expected.includes(id));
  if (unknown !== undefined) return `${what} names ${unknown}, which it was not asked about`;
  const missing = expected.find((id) => !named.includes(id));
  return missing === undefined ? undefined : `${what} leaves out ${missing}`;
}

type ScoreMode = 'whole' | 'legacy-fractions';

const legacyPrecision = 1e-7;

function scoreTolerance(mode: ScoreMode): number {
  return mode === 'legacy-fractions' ? legacyPrecision : 0;
}

function leadingOption<Chance extends { readonly chance: number }>(
  forecast: readonly Chance[],
  other: number,
  tolerance: number,
): Chance | undefined {
  const best = Math.max(...forecast.map(({ chance }) => chance));
  const [leader, second] = forecast.filter(({ chance }) => Math.abs(chance - best) <= tolerance);
  return second === undefined && best > other + tolerance ? leader : undefined;
}

function scoresOf(
  asked: readonly PuniScorablePoint[],
  scores: (typeof scoreReplySchema.infer)['scores'],
  mode: ScoreMode,
): PuniValueOrProblem<readonly PuniPointScore[]> {
  const tolerance = scoreTolerance(mode);
  const isChance = (weight: number) =>
    mode === 'whole' ? isPercent(weight) : weight >= 0 && weight <= 100;
  const ids = asked.map(({ id }) => id);
  const problem = idMismatch(
    scores.map(({ point }) => point),
    ids,
    'the scores',
  );
  if (problem !== undefined) return { problem };
  const judged: PuniPointScore[] = [];
  for (const { id, options } of asked) {
    const score = scores.find((entry) => entry.point === id);
    if (score === undefined) return { problem: `the scores leave out ${id}` };
    if (score.rationale.trim() === '') return { problem: `the rationale of ${id} is blank` };
    if (!isPercent(score.impact)) {
      return { problem: `the impact of ${id} is ${String(score.impact)}, not a percentage` };
    }
    const wrong = idMismatch(
      score.weights.map(({ option }) => option),
      options.map((option) => option.id),
      `the weights of ${id}`,
    );
    if (wrong !== undefined) return { problem: wrong };
    const weights = [...score.weights.map(({ weight }) => weight), score.other];
    const wrongWeight = weights.find((weight) => !isChance(weight));
    if (wrongWeight !== undefined) {
      return { problem: `a weight of ${id} is ${String(wrongWeight)}, not a percentage` };
    }
    const total = weights.reduce((sum, weight) => sum + weight, 0);
    if (Math.abs(total - 100) > tolerance) {
      return { problem: `the weights of ${id} add to ${String(total)}, not 100` };
    }
    const forecast = score.weights.map(({ option, weight }) => ({ option, chance: weight }));
    const other = score.other;
    const leader = leadingOption(forecast, other, tolerance);
    judged.push({
      impact: score.impact,
      rationale: score.rationale,
      forecast,
      other,
      ...(leader === undefined ? {} : { recommended: leader.option, confidence: leader.chance }),
    });
  }
  return { value: judged };
}

export function judgeScores(
  asked: readonly PuniScorablePoint[],
  scores: (typeof scoreReplySchema.infer)['scores'],
): PuniValueOrProblem<readonly PuniPointScore[]> {
  return scoresOf(asked, scores, 'whole');
}

/** The first missing or inconsistent part of a point's score. Convert puni.plan/6 shares to percentages first. */
export function recordedPointScoreProblem(
  point: PuniWorkflowPoint,
  mode: ScoreMode = 'whole',
): string | undefined {
  const { id, impact, rationale, forecast, other, recommended, confidence } = point;
  if (impact === undefined) return `the impact of ${id} is missing`;
  if (rationale === undefined) return `the rationale of ${id} is missing`;
  if (forecast === undefined) return `the forecast weights of ${id} are missing`;
  if (other === undefined) return `the other weight of ${id} is missing`;
  const options = pointOptionsProblem(point);
  if (mode === 'whole' && options !== undefined) return `the point ${id} ${options}`;
  const judged = scoresOf(
    [point],
    [
      {
        point: id,
        impact,
        rationale,
        weights: forecast.map(({ option, chance }) => ({ option, weight: chance })),
        other,
      },
    ],
    mode,
  );
  if (judged.problem !== undefined) return judged.problem;
  const [score] = judged.value;
  const madeConfidence = score?.confidence;
  const sameConfidence =
    madeConfidence === confidence ||
    (madeConfidence !== undefined &&
      confidence !== undefined &&
      Math.abs(madeConfidence - confidence) <= scoreTolerance(mode));
  return score?.recommended === recommended && sameConfidence
    ? undefined
    : `the recommendation or confidence of ${id} does not follow from its weights`;
}
