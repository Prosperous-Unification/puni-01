import {
  type DraftProblem,
  type ReviewProblem,
  takeReview,
  waive,
} from '@puni-monorepo/shared-drafting';
import {
  type Intent,
  intentReplies,
  readIntent,
  reviewedIntent,
  unsettled,
} from '@puni-monorepo/shared-intent';
import type { IntentSettings, ResolvedSettings } from '@puni-monorepo/shared-planning';
import {
  type IntentDocument,
  type IntentDraft,
  judgeIntentDocument,
  judgeTurn,
  type ReplyTurn,
} from '@puni-monorepo/shared-records';
import { type } from 'arktype';
import { type DraftCode, judgeDraft } from './draft-checks';
import { type IntentNext, nextOf } from './next';

/** What can be wrong with a reply. `schema` is one its node's reply schema does not take. */
export type IntentProblem = DraftProblem<'schema' | DraftCode | ReviewProblem>;

/**
 * One reply to take: an `Intent`, the reply, its `StoredStamp` without an id, and the time as an ISO
 * 8601 instant. All of it is checked, since a workflow's state or a command line gives it.
 */
export interface AdvanceInput {
  readonly intent: unknown;
  readonly reply: unknown;
  readonly stamp: unknown;
  readonly at: unknown;
}

/** The next intent and where it leads, or everything the reply must change. */
export type Advanced =
  | { readonly kind: 'advanced'; readonly intent: Intent; readonly next: IntentNext }
  | { readonly kind: 'refused'; readonly problems: readonly IntentProblem[] };

/** What no change to a reply can mend: the intent, its stamp or the time is wrong. */
export interface AdvanceFault {
  readonly kind: 'fault';
  readonly reason: string;
}

/** A document without how it ends. */
type Open = Omit<IntentDocument, 'outcome' | 'reason' | 'acceptance' | 'intent'>;
type Step = Intent | { readonly problems: readonly IntentProblem[] };

/** `document` without how it ends, with the reply of `turn` kept. */
function reopen(document: IntentDocument, turn: ReplyTurn): Open {
  const { schema, revision, run, derivedFrom, replaces, group, goal, direction } = document;
  const { basis, settings, rounds, reviews } = document;
  return {
    schema,
    revision,
    run: { ...run, endedAt: turn.at },
    derivedFrom,
    replaces,
    ...(group === undefined ? {} : { group }),
    goal,
    direction,
    basis,
    settings,
    rounds: [...rounds, turn.stamp],
    reviews,
  };
}

/** Why a reply its schema does not take is refused. */
function refuse(errors: type.errors): Step {
  return { problems: [{ code: 'schema', reason: errors.summary }] };
}

/** Takes the reply of `draft`: to the owner, or in force at once where the settings waive that. */
function takeDraft(open: Open, given: unknown, settings: ResolvedSettings<IntentSettings>): Step {
  const reply = intentReplies.draft(given);
  if (reply instanceof type.errors) return refuse(reply);
  const judged = judgeDraft(reply, open.basis, settings.values.traceAt);
  if ('problems' in judged) return judged;
  const { draft } = judged;
  const irreversible = draft.design.decisions
    .filter(({ reversible }) => !reversible)
    .map(({ id }) => id);
  const acceptance = waive(settings, irreversible);
  return acceptance === undefined
    ? { document: { ...open, ...unsettled(draft) }, work: { next: 'review' } }
    : {
        document: { ...open, outcome: 'accepted', intent: draft, acceptance },
        work: { next: 'file' },
      };
}

/** Takes the reply of `review`, which is of `draft`. */
function takeVerdict(open: Open, draft: IntentDraft, given: unknown, turn: ReplyTurn): Step {
  const reply = intentReplies.review(given);
  if (reply instanceof type.errors) return refuse(reply);
  const taken = takeReview(reply, reviewedIntent(open, draft), turn);
  if ('problems' in taken) return taken;
  const { review, ending } = taken;
  const reviewed = { ...open, reviews: [...open.reviews, review] };
  return ending.outcome === 'revise'
    ? { document: { ...reviewed, ...unsettled(draft) }, work: { next: 'draft' } }
    : { document: { ...reviewed, ...ending, intent: draft }, work: { next: 'file' } };
}

/**
 * Takes one reply: judges it, and answers the next intent and where it leads. It decides every route
 * and reads nothing, so the same input always has the same answer.
 */
export function advance({
  intent: givenIntent,
  reply,
  ...given
}: AdvanceInput): Advanced | AdvanceFault {
  const fault = (reason: string): AdvanceFault => ({ kind: 'fault', reason });
  const read = readIntent(givenIntent);
  if ('problem' in read) return fault(`the intent cannot be read: ${read.problem}`);
  const { settings } = read;
  const { document, work } = read.intent;
  if (work.next === 'file') return fault('the intent takes no more replies: it is to be filed');
  const judged = judgeTurn(given, work.next, document.rounds.length);
  if ('problem' in judged) return fault(judged.problem);
  const { turn } = judged;
  if (work.next === 'review' && turn.stamp.made.kind === 'performed') {
    return fault('an agent made the reply of review, which is for a person to make');
  }
  const open = reopen(document, turn);
  const step =
    work.next === 'review' && document.intent !== undefined
      ? takeVerdict(open, document.intent, reply, turn)
      : takeDraft(open, reply, settings);
  if ('problems' in step) return { kind: 'refused', problems: step.problems };
  const next = judgeIntentDocument(step.document);
  if ('problem' in next) return fault(`the next document is invalid: ${next.problem}`);
  const reached = { document: step.document, work: step.work };
  return { kind: 'advanced', intent: reached, next: nextOf(reached, settings.values) };
}
