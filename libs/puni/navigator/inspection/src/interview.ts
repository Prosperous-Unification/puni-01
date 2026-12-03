import {
  type Forecast,
  type Inspection,
  type InspectionAnswer,
  type InspectionQuestion,
  type InspectionReply,
  standingAnswer,
} from '@puni-monorepo/shared-inspection';
import type { InspectionDocument } from '@puni-monorepo/shared-records';
import { isFinished, scoresAreDue } from './routes';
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

/** Whether `document` has the ticket `number`. */
function hasTicket({ tickets }: InspectionDocument, number: number): boolean {
  return tickets.some((ticket) => ticket.number === number);
}

/** Whether `document` already has a notice that says `text`. */
function wasTold({ notices }: InspectionDocument, text: string): boolean {
  return notices.some((notice) => notice.text === text);
}

/** `document` with the owner told `text`, once however often what it is about is sent again. */
function tellOnce(document: InspectionDocument, text: string): InspectionDocument {
  return wasTold(document, text) ? document : addNotice(document, { kind: 'not-applied', text });
}

/** The forecast `question` had at `version`: the last one made up to then. */
function forecastAt(question: InspectionQuestion, version: number): Forecast | undefined {
  return question.history.findLast((entry) => entry.version <= version)?.forecast;
}

/** What each code of something withheld says of it. */
const withheldAs = {
  'host-path': 'a path of this host',
  credential: 'what looks like a credential',
  address: 'an IPv4 address',
} as const;

/** `document` with the owner told, once, of each thing they said that no record may hold. */
function tellWithheld(
  document: InspectionDocument,
  { withheld = [] }: InterviewReply,
): InspectionDocument {
  return withheld.reduce(
    (told, { line, ticket, code }) =>
      tellOnce(
        told,
        `what was said of ticket ${String(ticket)} in line ${String(line)} of the answers file was not applied: it holds ${withheldAs[code]}; say it again without that, under a new id`,
      ),
    document,
  );
}

/** Why `answer` is none to the question it names, or `undefined`. */
function whyUnusable(document: InspectionDocument, answer: GivenAnswer): string | undefined {
  const { ticket, version, choice, other } = answer;
  const question = document.questions.find((known) => known.id === answer.question);
  if (question === undefined) return `there is no question ${answer.question}`;
  if (!hasTicket(document, ticket)) return `there is no ticket ${String(ticket)}`;
  if (forecastAt(question, version) === undefined) {
    return `version ${String(version)} of ${question.id} was never shown`;
  }
  if ((choice === undefined) === (other === undefined)) {
    return 'it must give exactly one of choice and other';
  }
  if (other?.trim() === '') return 'its other is blank';
  if (choice !== undefined && !question.options.some((option) => option.id === choice)) {
    return `${choice} is no option of ${question.id}`;
  }
  return undefined;
}

/** Why the usable `answer` cannot be applied to `question` as it now is, or `undefined`. */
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

/** `document` with `given` kept, applied unless it cannot be used or is stale. */
function keepAnswer(
  document: InspectionDocument,
  given: GivenAnswer,
  turn: Turn,
): InspectionDocument {
  const question = document.questions.find(({ id }) => id === given.question);
  const forecast = question === undefined ? undefined : forecastAt(question, given.version);
  const whyUnused = whyUnusable(document, given);
  const whyNot =
    whyUnused ?? (question === undefined ? undefined : whyStale(document, question, given));
  const { id, ticket, version, choice = null, other = null, note } = given;
  const answer: InspectionAnswer = {
    id,
    ticket,
    question: given.question,
    version,
    choice,
    other,
    ...(note === undefined ? {} : { note }),
    ...(forecast === undefined ? {} : { forecast }),
    applied: whyNot === undefined,
    ...(whyNot === undefined ? {} : { whyNot }),
    by: turn.stamp.actor,
    at: turn.at,
    stamp: turn.stamp.id,
  };
  const kept = { ...document, answers: [...document.answers, answer] };
  if (whyNot !== undefined || question === undefined) {
    return addNotice(kept, {
      kind: 'not-applied',
      text: `${id} was not applied: ${whyNot ?? ''}`,
      ...(question === undefined ? {} : { question: question.id }),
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

/**
 * `document` with the owner's deferral, which withdraws an answer from no later ticket. A stale one
 * changes nothing, and one that names nothing known only has the owner told.
 */
function deferQuestion(
  document: InspectionDocument,
  { ticket, question: id, version }: InterviewReply['defer'][number],
): InspectionDocument {
  const isKnown = document.questions.some((question) => question.id === id);
  if (!isKnown || !hasTicket(document, ticket)) {
    const missing = isKnown ? `ticket ${String(ticket)}` : `question ${id}`;
    return tellOnce(document, `the deferral of ${id} was not taken: there is no ${missing}`);
  }
  return changeQuestion(document, id, (question) => {
    if (question.version !== version || question.status === 'moot') return question;
    const answer = standingAnswer(question, document.answers);
    if (answer !== undefined && ticket < answer.ticket) return question;
    return { ...without(question, 'answer'), status: 'deferred' };
  });
}

/**
 * `document` after the owner's `finish`, which counts only for the current ticket; of any other the
 * owner is told. One that came before its ticket never counts, however often it is sent again.
 */
function finishInterview(
  document: InspectionDocument,
  finish: InterviewReply['finish'],
): InspectionDocument {
  if (finish === undefined) return document;
  const { ticket, verdict, reason } = finish;
  const said = `the finish of ticket ${String(ticket)} (${verdict}: ${reason}) does not count`;
  const early = `${said}: there was no such ticket`;
  if (wasTold(document, early) || !hasTicket(document, ticket)) return tellOnce(document, early);
  if (ticket !== document.tickets.at(-1)?.number) {
    return tellOnce(document, `${said}: a later ticket was opened`);
  }
  const closed = closeNotices(document, ticket, () => true);
  return { ...closed, decision: { by: 'owner', verdict, reason, ticket } };
}

/**
 * Takes the owner's reply. An answer or a deferral whose id is known is ignored, so a reply sent twice
 * changes nothing. The others are applied in the order the questions assume each other, so one that goes
 * against an assumption makes a later one of the same reply stale. None of it is ever refused: the
 * answers file keeps what it holds, so each later reply would be refused too.
 */
export function takeInterview(inspection: Inspection, reply: InterviewReply, turn: Turn): Step {
  const { document } = inspection;
  const known = new Set(document.answers.map(({ id }) => id));
  const fresh = reply.answers.filter(({ id }) => {
    if (known.has(id)) return false;
    known.add(id);
    return true;
  });
  const depth = (answer: GivenAnswer) => assumptionDepth(document.questions, answer.question);
  let next = document;
  for (const answer of fresh.toSorted((left, right) => depth(left) - depth(right))) {
    next = keepAnswer(next, answer, turn);
  }
  const deferrals = new Set(inspection.work.deferrals);
  for (const deferral of reply.defer) {
    if (!deferrals.has(deferral.id)) next = deferQuestion(next, deferral);
    deferrals.add(deferral.id);
  }
  next = tellWithheld(next, reply);
  next = finishInterview(next, reply.finish);
  const applied = next.answers.slice(document.answers.length).some((answer) => answer.applied);
  const work = { ...workOf(inspection), deferrals: [...deferrals] };
  if (next.decision?.verdict === 'abandon') return { document: next, work, to: 'file' };
  if (applied) return { document: next, work, to: 'reassess' };
  if (scoresAreDue(next)) return { document: next, work, to: 'assess' };
  return { document: next, work, to: isFinished(next) ? 'conclude' : 'interview' };
}
