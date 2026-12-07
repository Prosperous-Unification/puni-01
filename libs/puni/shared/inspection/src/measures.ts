import type { PuniInspectSettings, PuniOutcomeSettings } from '@puni-monorepo/shared-planning';
import { riskOf, shareNotAtRisk, type PuniWeighedPoint } from '@puni-monorepo/shared-points';
import type { PuniInspectionDocument } from '@puni-monorepo/shared-records';
import { chanceOf, type PuniInspectionQuestion, isLive } from './questions';

type Round = PuniInspectionDocument['rounds'][number];

export type PuniInspectionRoundMeasures = Round['measures'];

export type PuniInspectionLeaveReason = PuniInspectionDocument['leftRounds'][number]['reason'];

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

export function lossOf(question: PuniInspectionQuestion): number {
  return riskOf(weigh(question));
}

export function confidenceOf(questions: readonly PuniInspectionQuestion[]): number {
  return shareNotAtRisk(questions.map(weigh));
}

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

/** Churn compares the questions both rounds had; discovery counts those this round asked. */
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

function isPlateau(rounds: readonly Round[], { plateau }: PuniInspectSettings): boolean {
  if (rounds.length <= plateau.rounds) return false;
  return rounds.slice(-plateau.rounds).every(({ measures }, index) => {
    const before = rounds[rounds.length - plateau.rounds + index - 1]?.measures.confidence ?? 0;
    return measures.churn === 0 && Math.abs(measures.confidence - before) < plateau.delta;
  });
}

/** Of several reasons the gate wins: it alone keeps an inspection from concluding. */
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
