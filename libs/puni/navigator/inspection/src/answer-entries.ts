import {
  type InspectionReply,
  inspectionReplies,
  replyOfSaid,
  type Said,
  saidIn,
} from '@puni-monorepo/shared-inspection';
import { leakIn } from '@puni-monorepo/shared-points';
import { type } from 'arktype';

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
 * whose paths no entry may hold, and the newest ticket the run shows. `taken` says that the run took a
 * finish of the ticket, and holds that finish, and what else came with it, where no entry does.
 */
export const answerEntry = ownerEntry
  .or({ '+': 'reject', kind: "'pinned'", roots: type(text).array(), 'ticket?': ordinal })
  .or({
    '+': 'reject',
    kind: "'taken'",
    ticket: ordinal,
    'finish?': { '+': 'reject', ...finish },
    'reply?': inspectionReplies.interview.pick('answers', 'defer', 'order'),
  });

/** One thing the owner said. */
export type OwnerEntry = typeof ownerEntry.infer;

/** One line of the answers file. */
export type AnswerEntry = typeof answerEntry.infer;

type Interview = InspectionReply['interview'];
type Finish = NonNullable<Interview['finish']>;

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

/** The newest ticket the run showed, 0 when none: nothing is kept of a later one. */
export function issuedTicket(entries: readonly AnswerEntry[]): number {
  return Math.max(
    0,
    ...entries.map((entry) => (entry.kind === 'pinned' ? (entry.ticket ?? 0) : 0)),
  );
}

/** What the owner said under `id`, if `entries` hold it. */
export function entryOf(entries: readonly AnswerEntry[], id: string): AnswerEntry | undefined {
  return entries.find((entry) => 'id' in entry && entry.id === id);
}

/** What `entry` says, and the finish it holds, as the owner's own or in a mark of the run. */
function contentOf(entry: AnswerEntry): {
  readonly said: readonly Said[];
  readonly finish?: Finish | undefined;
} {
  switch (entry.kind) {
    case 'pinned':
      return { said: [] };
    case 'taken': {
      const { ticket, finish: ended, reply } = entry;
      return {
        said: reply === undefined ? [] : saidIn(reply),
        finish: ended === undefined ? undefined : { ticket, ...ended },
      };
    }
    case 'finish': {
      const { ticket, verdict, reason } = entry;
      return { said: [], finish: { ticket, verdict, reason } };
    }
    case 'answer':
    case 'defer':
      return { said: [entry] };
  }
}

/**
 * What `entries` hold that a record may, given the paths of `roots`, and of the rest its line, its
 * ticket and why. What came with a finish the run took was said before what the file then held.
 */
function project(entries: readonly AnswerEntry[], roots: readonly string[]) {
  const batches: Said[] = [];
  const said: Said[] = [];
  const finishes: Finish[] = [];
  const withheld: NonNullable<Interview['withheld']> = [];
  for (const [index, entry] of entries.entries()) {
    if (entry.kind === 'pinned') continue;
    const isKept = (value: object): boolean => {
      const leak = leakIn(value, roots);
      if (leak === undefined) return true;
      withheld.push({ line: index + 1, ticket: entry.ticket, code: leak.code });
      return false;
    };
    if ('id' in entry && !isKept(entry)) continue;
    const { said: these, finish: ended } = contentOf(entry);
    const isMark = entry.kind === 'taken';
    (isMark ? batches : said).push(...these.filter((each) => !isMark || isKept(each)));
    if (ended !== undefined && (!isMark || isKept(ended))) finishes.push(ended);
  }
  return { said: [...batches, ...said], finishes, withheld };
}

/**
 * Everything `entries` hold, as one reply of the interview; what the inspection already has changes
 * nothing. Of several finishes it has the last, but none the run took: that one ended its ticket. What
 * holds something no record may, given the paths of `roots`, is withheld: the reply tells its line and
 * its ticket, not what it says.
 */
export function replyOf(entries: readonly AnswerEntry[], roots: readonly string[]): Interview {
  const { said, finishes, withheld } = project(entries, roots);
  const taken = finishedTicket(entries);
  const finished = finishes.findLast(({ ticket }) => ticket > taken);
  return {
    ...replyOfSaid(said),
    ...(finished === undefined ? {} : { finish: finished }),
    ...(withheld.length === 0 ? {} : { withheld }),
  };
}

/** The finish the run took last, where a record may hold it, given the paths of `roots`. */
export function takenFinish(
  entries: readonly AnswerEntry[],
  roots: readonly string[],
): Finish | undefined {
  const taken = finishedTicket(entries);
  return project(entries, roots).finishes.findLast(({ ticket }) => ticket === taken);
}

/**
 * The mark that closes the file after a finish of `ticket` that came in `given`. It holds all of
 * `given` that `entries` do not hold so that it may be kept. None where they are closed and hold it all.
 */
export function closingMark(
  entries: readonly AnswerEntry[],
  ticket: number,
  given: Interview,
  roots: readonly string[],
): AnswerEntry | undefined {
  const held = project(entries, roots);
  const ids = new Set(held.said.map(({ id }) => id));
  const fresh = saidIn(given).filter(({ id }) => !ids.has(id));
  const isHeld = held.finishes.some((known) => known.ticket === ticket);
  const ended = isHeld || given.finish?.ticket !== ticket ? undefined : given.finish;
  if (finishedTicket(entries) >= ticket && fresh.length === 0 && ended === undefined) {
    return undefined;
  }
  return {
    kind: 'taken',
    ticket,
    ...(ended === undefined ? {} : { finish: { verdict: ended.verdict, reason: ended.reason } }),
    ...(fresh.length === 0 ? {} : { reply: replyOfSaid(fresh) }),
  };
}
