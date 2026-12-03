import type { InspectionReply } from '@puni-monorepo/shared-inspection';
import { type } from 'arktype';
import { without } from './step';

const text = 'string > 0';
const ordinal = 'number.integer >= 1';
const common = { '+': 'reject', id: text, ticket: ordinal } as const;

/** One thing the owner said, as a line of the answers file holds it: an answer, a deferral or a finish. */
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
  });

/** One line of the answers file. */
export type AnswerEntry = typeof answerEntry.infer;

/** The last ticket the owner finished, 0 when none: only what they say of a later one is taken. */
export function finishedTicket(entries: readonly AnswerEntry[]): number {
  const finished = entries.filter(({ kind }) => kind === 'finish').map(({ ticket }) => ticket);
  return Math.max(0, ...finished);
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
    entries.flatMap((entry) => (entry.kind === 'finish' ? [] : [[entry.question, entry] as const])),
  );
  const defer = [...last.values()].flatMap(({ kind, question, version }) =>
    kind === 'defer' ? [{ question, version }] : [],
  );
  const finish = entries.findLast((entry) => entry.kind === 'finish');
  if (finish?.kind !== 'finish') return { answers, defer };
  const { ticket, verdict, reason } = finish;
  return { answers, defer, finish: { ticket, verdict, reason } };
}
