import {
  type Forecast,
  type Inspection,
  type InspectionAnswer,
  type InspectionQuestion,
  type InspectionReply,
  standingAnswer,
} from '@puni-monorepo/shared-inspection';
import type { InspectionDocument } from '@puni-monorepo/shared-records';
import { isFinished } from './routes';
import {
  addNotice,
  changeQuestion,
  closeNotices,
  type Step,
  type Turn,
  without,
  workOf,
} from './step';
import { assumptionDepth, shownEntry } from './ticket';

type InterviewReply = InspectionReply['interview'];
type GivenAnswer = InterviewReply['answers'][number];

/** The forecast `question` had at `version`: the last one made up to then. */
function forecastAt(question: InspectionQuestion, version: number): Forecast | undefined {
  return question.history.findLast((entry) => entry.version <= version)?.forecast;
}

/** What keeps `answer` from being kept at all. Whether it is stale is not such a problem. */
function answerProblems(document: InspectionDocument, answer: GivenAnswer): readonly string[] {
  const { id, choice, other } = answer;
  const question = document.questions.find((known) => known.id === answer.question);
  if (question === undefined) return [`${id} answers the unknown question ${answer.question}`];
  const problems: string[] = [];
  if (!document.tickets.some(({ number }) => number === answer.ticket)) {
    problems.push(`${id} names ticket ${String(answer.ticket)}, which there is not`);
  }
  if (answer.version < 1 || forecastAt(question, answer.version) === undefined) {
    problems.push(`${id} names version ${String(answer.version)}, which was never shown`);
  }
  if ((choice === undefined) === (other === undefined)) {
    problems.push(`${id} must give exactly one of choice and other`);
  }
  if (other?.trim() === '') problems.push(`${id} gives a blank other`);
  if (choice !== undefined && !question.options.some((option) => option.id === choice)) {
    problems.push(`${id} chooses ${choice}, which is no option of ${question.id}`);
  }
  return problems;
}

/** What is wrong with `reply`, whose new answers are `fresh`. */
function replyProblems(
  document: InspectionDocument,
  fresh: readonly GivenAnswer[],
  { defer, finish }: InterviewReply,
): readonly string[] {
  const unknown = defer.filter(
    ({ question }) => !document.questions.some((q) => q.id === question),
  );
  return [
    ...fresh.flatMap((answer) => answerProblems(document, answer)),
    ...unknown.map(({ question }) => `the unknown question ${question} is deferred`),
    ...(finish === undefined || document.tickets.some(({ number }) => number === finish.ticket)
      ? []
      : [`finish names ticket ${String(finish.ticket)}, which there is not`]),
  ];
}

/** Why `answer` cannot be applied to `question`, or `undefined`. */
function whyStale(
  document: InspectionDocument,
  question: InspectionQuestion,
  answer: GivenAnswer,
): string | undefined {
  const shown = shownEntry(document.tickets, answer, question.status === 'answered');
  if (shown === undefined) return `ticket ${String(answer.ticket)} did not show ${question.id}`;
  if (shown.version !== answer.version) {
    return `ticket ${String(answer.ticket)} showed version ${String(shown.version)}`;
  }
  if (question.status === 'moot') return `${question.id} is moot`;
  return question.version === answer.version
    ? undefined
    : `${question.id} is now at version ${String(question.version)}`;
}

/** The questions built on one of `options`, directly or through another such question. */
function downstream(
  questions: readonly InspectionQuestion[],
  options: readonly string[],
): readonly InspectionQuestion[] {
  const found = new Set<InspectionQuestion>();
  const pending = [...options];
  for (let option = pending.pop(); option !== undefined; option = pending.pop()) {
    for (const question of questions) {
      if (found.has(question) || !question.assumes.includes(option)) continue;
      found.add(question);
      pending.push(...question.options.map(({ id }) => id));
    }
  }
  return [...found].filter(({ status }) => status !== 'moot');
}

/** `document` with every question built on an option `answer` newly went against invalidated. */
function invalidate(
  document: InspectionDocument,
  answer: InspectionAnswer,
  before: InspectionAnswer | undefined,
): InspectionDocument {
  const { options = [] } = document.questions.find(({ id }) => id === answer.question) ?? {};
  const lost = options
    .map(({ id }) => id)
    .filter((id) => id !== answer.choice && (before === undefined || before.choice === id));
  let next = document;
  for (const { id, answer: standing } of downstream(document.questions, lost)) {
    next = changeQuestion(next, id, (question) => ({
      ...question,
      status: 'invalidated',
      invalidatedBy: answer.id,
      version: question.version + 1,
    }));
    if (standing === undefined) continue;
    next = addNotice(next, {
      kind: 'invalidated',
      text: `${id} was answered on an assumption that ${answer.id} went against`,
      question: id,
      answer: standing,
    });
  }
  return next;
}

/** `document` with `given` kept, applied unless it is stale. */
function keepAnswer(
  document: InspectionDocument,
  given: GivenAnswer,
  turn: Turn,
): InspectionDocument {
  const question = document.questions.find(({ id }) => id === given.question);
  const forecast = question === undefined ? undefined : forecastAt(question, given.version);
  if (question === undefined || forecast === undefined) return document;
  const whyNot = whyStale(document, question, given);
  const { id, ticket, version, choice = null, other = null, note } = given;
  const answer: InspectionAnswer = {
    id,
    ticket,
    question: question.id,
    version,
    choice,
    other,
    ...(note === undefined ? {} : { note }),
    forecast,
    applied: whyNot === undefined,
    ...(whyNot === undefined ? {} : { whyNot }),
    by: turn.stamp.actor,
    at: turn.at,
    stamp: turn.stamp.id,
  };
  const kept = { ...document, answers: [...document.answers, answer] };
  if (whyNot !== undefined) {
    return addNotice(kept, {
      kind: 'not-applied',
      text: `${id} was not applied: ${whyNot}`,
      question: question.id,
      answer: id,
    });
  }
  const settled = changeQuestion(kept, question.id, (known) => ({
    ...without(known, 'invalidatedBy'),
    status: 'answered',
    answer: id,
  }));
  const closed = closeNotices(settled, ticket, (notice) => notice.question === question.id);
  return invalidate(closed, answer, standingAnswer(question, document.answers));
}

/** `document` with the owner's deferral, which withdraws an answer. A stale one changes nothing. */
function deferQuestion(
  document: InspectionDocument,
  { question: id, version }: InterviewReply['defer'][number],
): InspectionDocument {
  return changeQuestion(document, id, (question) => {
    if (question.version !== version || question.status === 'moot') return question;
    return { ...without(question, 'answer'), status: 'deferred' };
  });
}

/** `document` after the owner's `finish`, which counts only for the current ticket. */
function finishInterview(
  document: InspectionDocument,
  finish: InterviewReply['finish'],
): InspectionDocument {
  if (finish === undefined || finish.ticket !== document.tickets.at(-1)?.number) return document;
  const { ticket, verdict, reason } = finish;
  const closed = closeNotices(document, ticket, () => true);
  return { ...closed, decision: { by: 'owner', verdict, reason, ticket } };
}

/**
 * Takes the owner's reply. An answer whose id is known is ignored, so a reply sent twice changes
 * nothing. The others are applied in the order the questions assume each other, so one that goes
 * against an assumption makes a later one of the same reply stale.
 */
export function takeInterview(inspection: Inspection, reply: InterviewReply, turn: Turn): Step {
  const { document } = inspection;
  const known = new Set(document.answers.map(({ id }) => id));
  const fresh = reply.answers.filter(({ id }) => {
    if (known.has(id)) return false;
    known.add(id);
    return true;
  });
  const problems = replyProblems(document, fresh, reply);
  if (problems.length > 0) return { problems };
  const depth = (answer: GivenAnswer) => assumptionDepth(document.questions, answer.question);
  let next = document;
  for (const answer of fresh.toSorted((left, right) => depth(left) - depth(right))) {
    next = keepAnswer(next, answer, turn);
  }
  for (const deferral of reply.defer) next = deferQuestion(next, deferral);
  next = finishInterview(next, reply.finish);
  const applied = next.answers.slice(document.answers.length).some((answer) => answer.applied);
  const work = workOf(inspection);
  if (next.decision?.verdict === 'abandon') return { document: next, work, to: 'file' };
  if (applied) return { document: next, work, to: 'reassess' };
  return { document: next, work, to: isFinished(next) ? 'conclude' : 'interview' };
}
