import type { InspectionReply } from '@puni-monorepo/shared-inspection';
import { leakIn } from '@puni-monorepo/shared-points';
import { type } from 'arktype';
import { without } from './step';

const text = 'string > 0';
const ordinal = 'number.integer >= 1';
const common = { '+': 'reject', id: text, ticket: ordinal } as const;
const finish = { verdict: "'proceed' | 'reject' | 'abandon'", reason: text } as const;

/** One thing the owner said: an answer, a deferral or a finish, under the id its sender gave it. */
export const ownerEntry = type({
  ...common,
  kind: "'answer'",
  question: text,
  version: ordinal,
  'choice?': text,
  'other?': text,
  'note?': text,
})
  .or({ ...common, kind: "'defer'", question: text, version: ordinal })
  .or({ ...common, kind: "'finish'", ...finish });

/**
 * One line of the answers file: what the owner said, or a mark of the run. No command writes a mark,
 * and none has an id, so no id of the owner's can be taken for one. `pinned` names the directories
 * whose paths no entry may hold. `taken` says that the run took a finish of the ticket, and holds that
 * finish where no entry does.
 */
export const answerEntry = ownerEntry
  .or({ '+': 'reject', kind: "'pinned'", roots: type(text).array() })
  .or({
    '+': 'reject',
    kind: "'taken'",
    ticket: ordinal,
    'finish?': { '+': 'reject', ...finish },
  });

/** One thing the owner said. */
export type OwnerEntry = typeof ownerEntry.infer;

/** One line of the answers file. */
export type AnswerEntry = typeof answerEntry.infer;

type Finish = NonNullable<InspectionReply['interview']['finish']>;

/**
 * The last ticket whose finish the run took, 0 when none: only what the owner says of a later one is
 * kept. A finish alone closes nothing, for it may name a ticket there is not.
 */
export function finishedTicket(entries: readonly AnswerEntry[]): number {
  return Math.max(0, ...entries.map((entry) => (entry.kind === 'taken' ? entry.ticket : 0)));
}

/** The directories whose paths no entry may hold, as far as the run said. */
export function pinnedRoots(entries: readonly AnswerEntry[]): readonly string[] {
  return entries.flatMap((entry) => (entry.kind === 'pinned' ? entry.roots : []));
}

/** What the owner said under `id`, if `entries` hold it. */
export function entryOf(entries: readonly AnswerEntry[], id: string): AnswerEntry | undefined {
  return entries.find((entry) => 'id' in entry && entry.id === id);
}

/** The finish `entry` holds, as the owner's own or in a mark of the run. */
function finishOf(entry: AnswerEntry): readonly Finish[] {
  if (entry.kind === 'finish') {
    const { ticket, verdict, reason } = entry;
    return [{ ticket, verdict, reason }];
  }
  return entry.kind === 'taken' && entry.finish !== undefined
    ? [{ ticket: entry.ticket, ...entry.finish }]
    : [];
}

/**
 * Everything `entries` hold, as one reply of the interview; what the inspection already has changes
 * nothing. A deferral counts only where the question was not answered after it, and of several
 * finishes the last. What holds something no record may, given the paths of `roots`, is withheld: the
 * reply tells its line and its ticket, not what it says.
 */
export function replyOf(
  entries: readonly AnswerEntry[],
  roots: readonly string[],
): InspectionReply['interview'] {
  const withheld = entries.flatMap((entry, index) => {
    if (!('id' in entry)) return [];
    const leak = leakIn(entry, roots);
    return leak === undefined ? [] : [{ line: index + 1, ticket: entry.ticket, code: leak.code }];
  });
  const lines = new Set(withheld.map(({ line }) => line));
  const kept = entries.filter((_, index) => !lines.has(index + 1));
  const answers = kept.flatMap((entry) =>
    entry.kind === 'answer' ? [without(entry, 'kind')] : [],
  );
  const last = new Map(
    kept.flatMap((entry) =>
      entry.kind === 'answer' || entry.kind === 'defer' ? [[entry.question, entry] as const] : [],
    ),
  );
  const defer = [...last.values()].flatMap((entry) =>
    entry.kind === 'defer' ? [without(entry, 'kind')] : [],
  );
  const finished = kept.flatMap(finishOf).at(-1);
  return {
    answers,
    defer,
    ...(finished === undefined ? {} : { finish: finished }),
    ...(withheld.length === 0 ? {} : { withheld }),
  };
}

/**
 * The mark that closes the file after a finish of `ticket`. It holds the finish `given` where `entries`
 * hold none of that ticket that may be kept.
 */
export function closingMark(
  entries: readonly AnswerEntry[],
  ticket: number,
  given: Finish | undefined,
  roots: readonly string[],
): AnswerEntry {
  const isHeld = replyOf(entries, roots).finish?.ticket === ticket;
  if (isHeld || given === undefined) return { kind: 'taken', ticket };
  const { verdict, reason } = given;
  return { kind: 'taken', ticket, finish: { verdict, reason } };
}
