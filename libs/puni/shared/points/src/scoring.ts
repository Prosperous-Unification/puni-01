import type { PuniValueOrProblem } from '@puni-monorepo/shared-failures';
import type { PuniWorkflowPointOption } from './point';
import type { scoreReplySchema } from './replies';

/** One thing a scorer can be asked about: its id and the options it offers. */
export interface PuniScorablePoint {
  readonly id: string;
  readonly options: readonly Pick<PuniWorkflowPointOption, 'id'>[];
}

/**
 * What a scorer's weights say of one thing. `recommended` and `confidence` are absent where the
 * options tie or another answer is at least as likely.
 */
export interface PuniPointScore {
  readonly impact: number;
  readonly rationale: string;
  readonly forecast: readonly { readonly option: string; readonly chance: number }[];
  readonly other: number;
  readonly recommended?: string;
  readonly confidence?: number;
}

/** Why the ids `named` are not exactly `expected`, each once, or `undefined`. */
export function idMismatch(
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

/** The option of a forecast that is likelier than every other one and than another answer. */
export function leadingOption<Chance extends { readonly chance: number }>(
  forecast: readonly Chance[],
  other: number,
): Chance | undefined {
  const best = Math.max(...forecast.map(({ chance }) => chance));
  const [leader, second] = forecast.filter(({ chance }) => chance === best);
  return second === undefined && best > other ? leader : undefined;
}

/** The score of each of `asked`, in its order, or the first thing wrong with `scores`. */
export function judgeScores(
  asked: readonly PuniScorablePoint[],
  scores: (typeof scoreReplySchema.infer)['scores'],
): PuniValueOrProblem<readonly PuniPointScore[]> {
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
    if (score.impact < 1 || score.impact > 10) {
      return { problem: `the impact of ${id} must be from 1 to 10` };
    }
    const wrong = idMismatch(
      score.weights.map(({ option }) => option),
      options.map((option) => option.id),
      `the weights of ${id}`,
    );
    if (wrong !== undefined) return { problem: wrong };
    const weights = [...score.weights.map(({ weight }) => weight), score.other];
    if (weights.some((weight) => weight < 0)) return { problem: `a weight of ${id} is below 0` };
    const total = weights.reduce((sum, weight) => sum + weight, 0);
    if (total === 0) return { problem: `the weights of ${id} are all 0` };
    const forecast = score.weights.map(({ option, weight }) => ({
      option,
      chance: weight / total,
    }));
    const other = score.other / total;
    const leader = leadingOption(forecast, other);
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
