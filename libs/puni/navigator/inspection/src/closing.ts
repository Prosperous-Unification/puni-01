import {
  type Forecast,
  type InspectionAnswer,
  type InspectionQuestion,
  isLive,
  outcomeOf,
  recommendationOf,
  type RecordValues,
  standingAnswer,
} from '@puni-monorepo/shared-inspection';
import type { InspectSettings } from '@puni-monorepo/shared-planning';
import { type InspectionDocument, recordSummaryWordBudget } from '@puni-monorepo/shared-records';
import { without } from './step';
import { shownEntry } from './ticket';

type Assumption = InspectionDocument['assumptions'][number];

/**
 * What a live `question` is taken to be answered with: the option the owner chose before it was
 * invalidated, else the recommendation. None where there is neither.
 */
function assumedOption(
  question: InspectionQuestion,
  answers: readonly InspectionAnswer[],
): string | undefined {
  const answer = standingAnswer(question, answers);
  return answer === undefined ? question.recommended : (answer.choice ?? undefined);
}

/** What `question` is assumed to be answered with, what follows if that is wrong, and what reopens it. */
function assume(question: InspectionQuestion, option: string): Assumption {
  const others = question.options.filter(({ id }) => id !== option);
  const facts =
    question.facts.length === 0 ? '' : `, or ${question.facts.join(', ')} no longer holds`;
  return {
    question: question.id,
    option,
    ifWrong: `One of these holds instead. ${others.map(({ id, text, consequences }) => `${id}: ${text} ${consequences}`).join(' ')}`,
    reopenedBy: `The owner answers ${question.id} otherwise${facts}.`,
  };
}

/** `document` with every question that is still live assumed, where there is something to assume. */
export function assumeTheRest(document: InspectionDocument): InspectionDocument {
  const assumptions: Assumption[] = [];
  const questions = document.questions.map((question) => {
    const option = isLive(question) ? assumedOption(question, document.answers) : undefined;
    if (option === undefined) return question;
    assumptions.push(assume(question, option));
    return question.answer === undefined ? { ...question, status: 'assumed' as const } : question;
  });
  return { ...document, questions, assumptions };
}

/** The plans grouped as the owner chose, or none while that stands unanswered. */
function chosenGroups({ questions, answers }: InspectionDocument): InspectionDocument['groups'] {
  return questions.flatMap((question) => {
    if (question.status !== 'answered') return [];
    const choice = standingAnswer(question, answers)?.choice;
    return question.options.find(({ id }) => id === choice)?.groups ?? [];
  });
}

/** An answer that can be held against its forecast. */
type JudgedAnswer = InspectionAnswer & { readonly forecast: Forecast };

/** The squared distance of `forecast` from what was chosen, over every option and `other`. */
function brierOf({ forecast, choice }: JudgedAnswer): number {
  const distance = (chance: number, happened: boolean) => (chance - Number(happened)) ** 2;
  return forecast.options.reduce(
    (sum, { option, chance }) => sum + distance(chance, option === choice),
    distance(forecast.other, choice === null),
  );
}

/** How good the forecasts were: over the last applied answer to each question. */
export function calibrate({
  answers,
  tickets,
}: Pick<InspectionDocument, 'answers' | 'tickets'>): InspectionDocument['calibration'] {
  const last = new Map(
    answers.flatMap(({ forecast, ...answer }) =>
      answer.applied && forecast !== undefined
        ? [[answer.question, { ...answer, forecast }] as const]
        : [],
    ),
  );
  const judged = [...last.values()];
  const isAudited = (answer: InspectionAnswer) =>
    shownEntry(tickets, answer, true)?.audited === true;
  const hitsOf = (counted: readonly JudgedAnswer[]) => ({
    hits: counted.filter(
      ({ choice, forecast }) => choice !== null && recommendationOf(forecast) === choice,
    ).length,
    of: counted.length,
  });
  const total = judged.reduce((sum, answer) => sum + brierOf(answer), 0);
  return {
    brier: { score: judged.length === 0 ? null : total / judged.length, of: judged.length },
    audited: hitsOf(judged.filter(isAudited)),
    unaudited: hitsOf(judged.filter((answer) => !isAudited(answer))),
  };
}

/** `document` with everything that follows from the rest: groups, calibration, outcome and why. */
export function settle(
  document: InspectionDocument,
  at: string,
  settings: InspectSettings,
): InspectionDocument {
  const settled: InspectionDocument = {
    ...without(document, 'reason'),
    run: { ...document.run, endedAt: at },
    groups: chosenGroups(document),
    calibration: calibrate(document),
  };
  const { outcome, reasons } = outcomeOf(settled, settings);
  return {
    ...settled,
    outcome,
    ...(reasons.length === 0 ? {} : { reason: reasons.join('; ') }),
  };
}

/** `text` on one line, in at most `limit` words. */
function firstWords(text: string, limit: number): string {
  return text.trim().split(/\s+/u).slice(0, limit).join(' ');
}

/** What an inspection is filed under where no agent concluded it. */
export function recordValuesOf({ goal, outcome }: InspectionDocument): RecordValues {
  return {
    title: `Inspection: ${firstWords(goal, 12)}`,
    topics: 'planning',
    summary: firstWords(
      `The inspection ended ${outcome}. Its goal: ${goal}`,
      recordSummaryWordBudget,
    ),
  };
}
