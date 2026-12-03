import { isRecord } from '@puni-monorepo/shared-checkout';
import { type } from 'arktype';

/** The inferred type `Value`, every object and list of it read-only, as a stored document is. */
export type Stored<Value> = Value extends readonly (infer Item)[]
  ? readonly Stored<Item>[]
  : Value extends object
    ? { readonly [Key in keyof Value]: Stored<Value[Key]> }
    : Value;

/** Text that is not empty. */
export const text = 'string > 0';

/** An instant, as ISO 8601 text. */
export const instant = 'string.date.iso';

/** A chance, or a part of a whole. */
export const share = '0 <= number <= 1';

/** How much a wrong answer costs, from 1 to 10. */
export const impact = '1 <= number.integer <= 10';

/** A whole number from 1. */
export const ordinal = 'number.integer >= 1';

/** A whole number from 0. */
export const count = 'number.integer >= 0';

/** A git commit's hash, whole or shortened. */
export const commit = type(/^[0-9a-f]{7,64}$/u);

/** A SHA-256, as lower-case hex. */
export const digest = type(/^[0-9a-f]{64}$/u);

/** The id of a question. */
export const questionId = type(/^Q[1-9]\d*$/u);

/** The id of a kept reply, unique in its document. */
export const stampId = type(/^S[1-9]\d*$/u);

/** A `RecordRef`. */
export const recordRef = type({ '+': 'reject', path: text, digest });

/** Who did something: an `Actor` of the service library. */
export const actor = type({ '+': 'reject', kind: "'person' | 'agent' | 'worker'", id: text });

/** The title, topics and summary a record is filed under. */
export const recordValues = type({ '+': 'reject', title: text, topics: text, summary: text });

/** The run that made a document. */
export const run = type({ '+': 'reject', id: text, startedAt: instant, endedAt: instant });

const tokens = type(count).or("'missing'");

/** How a reply was made, as the engine's `ReplyOrigin`. */
const origin = type({ '+': 'reject', kind: "'handedOut'" }).or({
  '+': 'reject',
  kind: "'performed'",
  tries: type({
    '+': 'reject',
    strategy: text,
    agent: text,
    model: text,
    'effort?': 'string | undefined',
    tokens: { '+': 'reject', input: tokens, output: tokens },
  }).array(),
});

/**
 * A reply as its document keeps it: the engine's `RoundStamp`, under an id, with where and by whom
 * the reply was made. `host` is the id the run's env gives its host; `head` and `tree` are the
 * commit checked out and a digest of the working tree. Whole, so the run's own store can be deleted.
 */
export const stamp = type({
  '+': 'reject',
  id: stampId,
  node: text,
  startedAt: instant,
  endedAt: instant,
  actor,
  host: text,
  puni: text,
  head: commit,
  tree: digest,
  made: origin,
  refusals: type({ '+': 'reject', code: "'unreadable' | 'schema'", made: origin })
    .or({ '+': 'reject', code: "'judge'", 'judged?': 'string | undefined', made: origin })
    .array(),
});

/** A reply as a document keeps it. */
export type StoredStamp = Stored<typeof stamp.infer>;

/** `value` as a kept reply's stamp, or what is wrong with it. */
function judgeStamp(
  value: unknown,
): { readonly stamp: StoredStamp } | { readonly problem: string } {
  const judged = stamp(value);
  return judged instanceof type.errors ? { problem: judged.summary } : { stamp: judged };
}

/** The reply being taken: its kept stamp, and the time. */
export interface ReplyTurn {
  readonly stamp: StoredStamp;
  readonly at: string;
}

const time = type(instant);

/**
 * The turn of a reply of `node` to a document that has kept `kept` stamps: `given.stamp` under the
 * next id, and `given.at`; or why they cannot be used.
 */
export function judgeTurn(
  given: { readonly stamp: unknown; readonly at: unknown },
  node: string,
  kept: number,
): { readonly turn: ReplyTurn } | { readonly problem: string } {
  const id = `S${String(kept + 1)}`;
  const stamped = judgeStamp({ ...(isRecord(given.stamp) ? given.stamp : {}), id });
  if ('problem' in stamped) return { problem: `the stamp cannot be used: ${stamped.problem}` };
  const { stamp: judged } = stamped;
  if (judged.node !== node) {
    return { problem: `the reply is of ${judged.node}; the next is of ${node}` };
  }
  const at = time(given.at);
  if (at instanceof type.errors) return { problem: `the time cannot be used: ${at.summary}` };
  return { turn: { stamp: judged, at } };
}

/** What of an earlier document something delivers or answers; the goal alone has no id. */
export const trace = type({
  '+': 'reject',
  kind: "'goal' | 'question' | 'constraint' | 'requirement' | 'decision'",
  'id?': text,
});

/** One look at a draft, whose `digest` names exactly what was seen. */
export const review = type({
  '+': 'reject',
  digest,
  verdict: "'accept' | 'revise' | 'reject' | 'abandon'",
  'notes?': text,
  by: actor,
  at: instant,
});

/** One look at a draft, as a document keeps it. */
export type StoredReview = Stored<typeof review.infer>;

/**
 * Why a draft is in force: its owner accepted it, or a committed settings file waived that. A
 * waiver lists the ids of the choices in the draft that cannot be undone, which nobody looked at.
 */
export const acceptance = type({ '+': 'reject', kind: "'owner'", digest, by: actor }).or({
  '+': 'reject',
  kind: "'waived'",
  settings: { '+': 'reject', path: text, commit, digest },
  irreversible: type(text).array(),
});

/** Why a draft is in force, as a document keeps it. */
export type StoredAcceptance = Stored<typeof acceptance.infer>;

/**
 * What every document of a drafted record holds beside its schema name and outcome. `settings` is
 * opaque, so a new setting needs no new version of the document.
 */
export const drafted = {
  '+': 'reject',
  revision: count,
  run,
  derivedFrom: recordRef,
  replaces: recordRef.array(),
  settings: 'object',
  rounds: stamp.array(),
  reviews: review.array(),
} as const;
