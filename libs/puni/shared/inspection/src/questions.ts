import { leadingOption } from '@puni-monorepo/shared-points';
import type { PuniInspectionDocument } from '@puni-monorepo/shared-records';

export type PuniInspectionQuestion = PuniInspectionDocument['questions'][number];

export type PuniInspectionAnswer = PuniInspectionDocument['answers'][number];

export type PuniOptionForecast = NonNullable<PuniInspectionQuestion['forecast']>;

export function isLive({ status }: Pick<PuniInspectionQuestion, 'status'>): boolean {
  return status !== 'moot' && status !== 'answered';
}

/** One the owner answered takes no score, even when it was invalidated since. */
export function needsScore(question: PuniInspectionQuestion): boolean {
  return (
    isLive(question) &&
    question.answer === undefined &&
    question.history.at(-1)?.version !== question.version
  );
}

export function recommendationOf(forecast: PuniOptionForecast): string | undefined {
  return leadingOption(forecast.options, forecast.other)?.option;
}

export function chanceOf(
  question: Pick<PuniInspectionQuestion, 'forecast' | 'recommended'>,
): number {
  const { forecast, recommended } = question;
  return forecast?.options.find(({ option }) => option === recommended)?.chance ?? 0;
}

export function standingAnswer(
  question: Pick<PuniInspectionQuestion, 'answer'>,
  answers: readonly PuniInspectionAnswer[],
): PuniInspectionAnswer | undefined {
  return answers.find(({ id }) => id === question.answer);
}

export function unassessedAnswers(
  document: Pick<PuniInspectionDocument, 'answers' | 'reassessments'>,
): readonly PuniInspectionAnswer[] {
  const covered = new Set(document.reassessments.flatMap(({ covers }) => covers));
  return document.answers.filter(({ id, applied }) => applied && !covered.has(id));
}
