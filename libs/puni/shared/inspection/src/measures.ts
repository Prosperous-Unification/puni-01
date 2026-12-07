import type { PuniInspectSettings, PuniOutcomeSettings } from '@puni-monorepo/shared-planning';
import { riskOf, shareNotAtRisk, type PuniWeighedPoint } from '@puni-monorepo/shared-points';
import type { PuniInspectionDocument } from '@puni-monorepo/shared-records';
import { chanceOf, type PuniInspectionQuestion, isLive } from './questions';

type Round = PuniInspectionDocument['rounds'][number];

/** The figures of a round, all of which can be computed again from the snapshots. */
export type PuniInspectionRoundMeasures = Round['measures'];

/** Why the rounds ended. */
export type PuniInspectionLeaveReason = PuniInspectionDocument['leftRounds'][number]['reason'];

/** The impact of all `questions` together. */
export function totalImpact(questions: readonly Pick<PuniInspectionQuestion, 'impact'>[]): number {
  return questions.reduce((total, { impact = 0 }) => total + impact, 0);
}

function weigh(question: PuniInspectionQuestion): PuniWeighedPoint {
  const settled = question.status === 'moot' ? 'moot' : 'settled';
  return {
    impact: question.impact ?? 0,
    chance: chanceOf(question),
    state: isLive(question) ? 'live' : settled,
  };
}

/** The impact `question` puts at risk: none once it is answered or moot. */
export function lossOf(question: PuniInspectionQuestion): number {
  return riskOf(weigh(question));
}

/** The share of impact that is not at risk; 1 when there is none. */
export function confidenceOf(questions: readonly PuniInspectionQuestion[]): number {
  return shareNotAtRisk(questions.map(weigh));
}

/**
 * Whether `question` is for its owner first: of high impact with an unlikely recommendation, or one
 * that was scored and has no recommendation, or where another answer is the likeliest.
 */
export function isBlocker(
  question: PuniInspectionQuestion,
  { stop }: Pick<PuniOutcomeSettings, 'stop'>,
): boolean {
  if (!isLive(question)) return false;
  const { forecast, recommended, impact = 0 } = question;
  const isUnclear =
    forecast !== undefined &&
    (recommended === undefined || forecast.options.every(({ chance }) => chance < forecast.other));
  return isUnclear || (impact >= stop.blocker.impact && chanceOf(question) < stop.blocker.p);
}

/**
 * The measures of the round that ends with `questions`, after the round that ended with `previous`.
 * Churn looks at the questions both rounds had; discovery counts the questions a round itself asked.
 */
export function measureRound(
  questions: readonly PuniInspectionQuestion[],
  previous: Round['snapshot'] | undefined,
  settings: PuniInspectSettings,
): PuniInspectionRoundMeasures {
  const before = new Map(previous?.map((entry) => [entry.question, entry]));
  const kept = questions.filter(({ id, status }) => status !== 'moot' && before.has(id));
  const changed = kept.filter(({ id, recommended }) => before.get(id)?.recommended !== recommended);
  const added = questions.filter(({ id, origin }) => origin === 'round' && !before.has(id));
  const impact = totalImpact(questions);
  return {
    method: 'loss/1',
    confidence: confidenceOf(questions),
    blockers: questions.filter((question) => isBlocker(question, settings)).length,
    churn: kept.length === 0 ? 0 : changed.length / kept.length,
    discovery: impact === 0 ? 0 : totalImpact(added) / impact,
  };
}

/** Whether the last `plateau.rounds` of `rounds` changed no recommendation and hardly any confidence. */
function isPlateau(rounds: readonly Round[], { plateau }: PuniInspectSettings): boolean {
  if (rounds.length <= plateau.rounds) return false;
  return rounds.slice(-plateau.rounds).every(({ measures }, index) => {
    const before = rounds[rounds.length - plateau.rounds + index - 1]?.measures.confidence ?? 0;
    return measures.churn === 0 && Math.abs(measures.confidence - before) < plateau.delta;
  });
}

/**
 * Why the rounds end after the last of `rounds`, or `undefined` when they go on. Of several reasons
 * the gate wins: it alone keeps an inspection from concluding.
 */
export function leaveReason(
  rounds: readonly Round[],
  saturated: boolean,
  settings: PuniInspectSettings,
): PuniInspectionLeaveReason | undefined {
  const last = rounds.at(-1);
  if (last === undefined) return undefined;
  const { number, measures } = last;
  const { gate, saturation } = settings.stop;
  if (gate !== null && number >= gate.afterRound && measures.confidence < gate.below) return 'gate';
  if (number >= settings.minRounds && measures.confidence >= settings.threshold) return 'threshold';
  const isSaturated = saturated && measures.discovery < saturation;
  if (number >= settings.minRounds && isSaturated) return 'saturated';
  if (isPlateau(rounds, settings)) return 'plateau';
  return number >= settings.maxRounds ? 'round-limit' : undefined;
}
