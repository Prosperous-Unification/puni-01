import { leadingOption } from '@puni-monorepo/shared-points';
import type { PuniInspectionDocument } from '@puni-monorepo/shared-records';

/** A question of an inspection, as its document keeps it. */
export type PuniInspectionQuestion = PuniInspectionDocument['questions'][number];

/** The answer of an inspection's owner, as its document keeps it. */
export type PuniInspectionAnswer = PuniInspectionDocument['answers'][number];

/** The chance that the owner would choose each option, or another answer. */
export type PuniOptionForecast = NonNullable<PuniInspectionQuestion['forecast']>;

/** Whether `question` is open in any way: neither moot nor settled by an answer. */
export function isLive({ status }: Pick<PuniInspectionQuestion, 'status'>): boolean {
  return status !== 'moot' && status !== 'answered';
}

/**
 * Whether `question` must be scored before it is shown: it is new, revised or invalidated. One the
 * owner answered takes no score, even when it was invalidated since.
 */
export function needsScore(question: PuniInspectionQuestion): boolean {
  return (
    isLive(question) &&
    question.answer === undefined &&
    question.history.at(-1)?.version !== question.version
  );
}

/** The option `forecast` recommends: none on a tie, or where another answer is as likely. */
export function recommendationOf(forecast: PuniOptionForecast): string | undefined {
  return leadingOption(forecast.options, forecast.other)?.option;
}

/** The chance that the owner would choose what is recommended; 0 where nothing is. */
export function chanceOf(
  question: Pick<PuniInspectionQuestion, 'forecast' | 'recommended'>,
): number {
  const { forecast, recommended } = question;
  return forecast?.options.find(({ option }) => option === recommended)?.chance ?? 0;
}

/** The answer that stands for `question`, of `answers`. */
export function standingAnswer(
  question: Pick<PuniInspectionQuestion, 'answer'>,
  answers: readonly PuniInspectionAnswer[],
): PuniInspectionAnswer | undefined {
  return answers.find(({ id }) => id === question.answer);
}

/** The answers applied since the last reassessment. */
export function unassessedAnswers(
  document: Pick<PuniInspectionDocument, 'answers' | 'reassessments'>,
): readonly PuniInspectionAnswer[] {
  const covered = new Set(document.reassessments.flatMap(({ covers }) => covers));
  return document.answers.filter(({ id, applied }) => applied && !covered.has(id));
}
