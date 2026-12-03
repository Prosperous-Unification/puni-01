import type { InspectionReply } from '@puni-monorepo/shared-inspection';
import { type } from 'arktype';
import { without } from './step';

const text = 'string > 0';
const ordinal = 'number.integer >= 1';
const common = { '+': 'reject', id: text, ticket: ordinal } as const;

/**
 * One thing the owner said, as a line of the answers file holds it: an answer, a deferral or a finish;
 * or that the run took a finish.
 */
export const answerEntry = type({
  ...common,
  kind: "'answer'",
  question: text,
  version: ordinal,
  'choice?': text,
  'other?': text,
  'note?': text,
})
  .or({ ...common, kind: "'defer'", question: text, version: ordinal })
  .or({
    ...common,
    kind: "'finish'",
    verdict: "'proceed' | 'reject' | 'abandon'",
    reason: text,
  })
  /** The run's own word that it took a finish of the ticket. No command writes it. */
  .or({ ...common, kind: "'taken'" });

/** One line of the answers file. */
export type AnswerEntry = typeof answerEntry.infer;

/**
 * The last ticket whose finish the run took, 0 when none: only what the owner says of a later one is
 * kept. A finish alone closes nothing, for it may name a ticket there is not.
 */
export function finishedTicket(entries: readonly AnswerEntry[]): number {
  const finished = entries.filter(({ kind }) => kind === 'taken').map(({ ticket }) => ticket);
  return Math.max(0, ...finished);
}

/**
 * `entries` without what was added too late: a thing the owner said of a ticket after the run took a
 * finish of that ticket or a later one.
 */
export function inTime(entries: readonly AnswerEntry[]): readonly AnswerEntry[] {
  return entries.filter(
    ({ kind, ticket }, index) =>
      kind === 'taken' || ticket > finishedTicket(entries.slice(0, index)),
  );
}

/**
 * Everything `entries` hold, as one reply of the interview; what the inspection already has changes
 * nothing. A deferral counts only where the question was not answered after it, and of several
 * finishes the last.
 */
export function replyOf(entries: readonly AnswerEntry[]): InspectionReply['interview'] {
  const answers = entries.flatMap((entry) => {
    if (entry.kind !== 'answer') return [];
    return [without(entry, 'kind')];
  });
  const last = new Map(
    entries.flatMap((entry) =>
      entry.kind === 'answer' || entry.kind === 'defer' ? [[entry.question, entry] as const] : [],
    ),
  );
  const defer = [...last.values()].flatMap(({ kind, ticket, question, version }) =>
    kind === 'defer' ? [{ ticket, question, version }] : [],
  );
  const finish = entries.findLast((entry) => entry.kind === 'finish');
  if (finish?.kind !== 'finish') return { answers, defer };
  const { ticket, verdict, reason } = finish;
  return { answers, defer, finish: { ticket, verdict, reason } };
}
