import {
  chanceOf,
  type Inspection,
  type InspectionQuestion,
  type InspectionTarget,
  isBlocker,
  isLive,
  needsScore,
  type RecordValues,
  standingAnswer,
  unassessedAnswers,
} from '@puni-monorepo/shared-inspection';
import type { InspectSettings } from '@puni-monorepo/shared-planning';
import type { InspectionDocument } from '@puni-monorepo/shared-records';
import { recordValuesOf } from './closing';

type Direction = readonly {
  readonly question: string;
  readonly text: string;
  readonly answer: string | null;
}[];

/** Where a reply leads: the node, and the input its task shows. */
export interface InspectionNext {
  readonly node: InspectionTarget;
  readonly input: Readonly<Record<string, unknown>>;
}

/** The text of the option `id` of `question`, or `null` when there is none. */
function textOf({ options }: InspectionQuestion, id: string | null | undefined): string | null {
  return options.find((option) => option.id === id)?.text ?? null;
}

/** Each standing question with the owner's answer, else its recommendation. */
function directionOf({ questions, answers }: InspectionDocument): Direction {
  return questions
    .filter(({ status }) => status !== 'moot')
    .map((question) => {
      const answer = standingAnswer(question, answers);
      const chosen = answer?.other ?? textOf(question, answer?.choice ?? question.recommended);
      return { question: question.id, text: question.text, answer: chosen };
    });
}

/** What every agent is shown of a question: what it asks and offers, and no figure. */
function shape({ id, text, facts, assumes, options, status }: InspectionQuestion) {
  return { id, text, facts, assumes, options, status };
}

/** What the owner is shown: the current ticket, what was settled, and what waits for them. */
function interviewInput(document: InspectionDocument, settings: InspectSettings) {
  const { questions, notices, answers } = document;
  const ticket = document.tickets.at(-1);
  const shown = (ticket?.shown ?? []).flatMap((entry) => {
    const question = questions.find(({ id }) => id === entry.question);
    return question === undefined
      ? []
      : {
          ...entry,
          ...shape(question),
          impact: question.impact,
          forecast: question.forecast,
          recommended: question.recommended ?? null,
          confidence: chanceOf(question),
          why: question.rationale,
          blocks: isBlocker(question, settings),
          invalidatedBy: question.invalidatedBy ?? null,
        };
  });
  const listed = new Set(shown.map(({ id }) => id));
  return {
    goal: document.goal,
    direction: document.direction,
    ticket: ticket?.number,
    questions: shown,
    notShown: questions.filter((q) => isLive(q) && !listed.has(q.id)).map(({ id }) => id),
    settled: questions
      .filter(({ status }) => status === 'answered')
      .map((q) => ({ question: q.id, answer: standingAnswer(q, answers) })),
    notices: notices.filter(({ closedBy }) => closedBy === undefined),
  };
}

/** What each node is shown. */
function inputOf(
  node: InspectionTarget,
  { document, work }: Inspection,
  settings: InspectSettings,
): InspectionNext['input'] {
  const { goal, facts, questions, answers, commit } = document;
  switch (node) {
    case 'ask':
      return {
        goal,
        commit,
        facts,
        questions: questions.map(shape),
        direction: directionOf(document),
        bounds: { questions: settings.questions, options: settings.options },
        ...(settings.reconcile ? { plans: document.reconciles } : {}),
      };
    case 'assess': {
      const asked = questions.filter(needsScore);
      const cited = new Set(asked.flatMap((question) => question.facts));
      return {
        goal,
        impact: settings.impact,
        facts: facts.filter(({ id }) => cited.has(id)),
        questions: asked.map(shape),
      };
    }
    case 'interview':
      return interviewInput(document, settings);
    case 'reassess':
      return {
        goal,
        facts,
        questions: questions.map(shape),
        answers: unassessedAnswers(document),
        bounds: { options: settings.options },
      };
    case 'conclude':
      return {
        goal,
        direction: directionOf(document),
        rationale: document.direction,
        decision: document.decision ?? null,
        assumptions: document.assumptions,
        answers,
      };
    case 'file':
      return {
        outcome: document.outcome,
        record: (work.record ?? recordValuesOf(document)) satisfies RecordValues,
      };
  }
}

/** Where `inspection` stands: the node whose reply comes next, and what it is shown. */
export function nextOf(inspection: Inspection, settings: InspectSettings): InspectionNext {
  const node = inspection.work.next;
  return { node, input: inputOf(node, inspection, settings) };
}
