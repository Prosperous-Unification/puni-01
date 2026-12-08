import type { PuniValueOrProblem } from '@puni-monorepo/shared-failures';
import { isPercent, type PuniPercent } from './percent';
import type { PuniWorkflowPointOption } from './point';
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
  const unknown = named.find((id) => !expected.includes(id));
  if (unknown !== undefined) return `${what} names ${unknown}, which it was not asked about`;
  const missing = expected.find((id) => !named.includes(id));
  return missing === undefined ? undefined : `${what} leaves out ${missing}`;
}

export function leadingOption<Chance extends { readonly chance: number }>(
  forecast: readonly Chance[],
  other: number,
): Chance | undefined {
  const best = Math.max(...forecast.map(({ chance }) => chance));
  const [leader, second] = forecast.filter(({ chance }) => chance === best);
  return second === undefined && best > other ? leader : undefined;
}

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
    const wrongWeight = weights.find((weight): boolean => !isPercent(weight));
    if (wrongWeight !== undefined) {
      return { problem: `a weight of ${id} is ${String(wrongWeight)}, not a percentage` };
    }
    const total = weights.reduce((sum, weight) => sum + weight, 0);
    if (total !== 100) {
      return { problem: `the weights of ${id} add to ${String(total)}, not 100` };
    }
    const forecast = score.weights.map(({ option, weight }) => ({ option, chance: weight }));
    const other = score.other;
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
