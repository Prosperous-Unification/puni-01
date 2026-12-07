import { isRecord } from '@puni-monorepo/shared-checkout';
import { type } from 'arktype';

/** The inferred type `Value`, every object and list of it read-only, as a stored document is. */
export type PuniDeepReadonly<Value> = Value extends readonly (infer Item)[]
  ? readonly PuniDeepReadonly<Item>[]
  : Value extends object
    ? { readonly [Key in keyof Value]: PuniDeepReadonly<Value[Key]> }
    : Value;

/** Text that is not empty. */
export const textSchemaText = 'string > 0';

/** An instant, as ISO 8601 text. */
export const instantSchemaText = 'string.date.iso';

/** A whole number from 0. */
export const countFromZeroSchemaText = 'number.integer >= 0';

/** A git commit's hash, whole or shortened. */
export const commitSchema = type(/^[0-9a-f]{7,64}$/u);

/** A SHA-256, as lower-case hex. */
export const digestSchema = type(/^[0-9a-f]{64}$/u);

/** The id of a question. */
export const questionIdSchema = type(/^Q[1-9]\d*$/u);

/** The id of a kept reply, unique in its document. */
export const replyStampIdSchema = type(/^S[1-9]\d*$/u);

/** A `PuniRecordRef`. */
export const recordRefSchema = type({ '+': 'reject', path: textSchemaText, digest: digestSchema });

/** Who did something: an `PuniServiceCallActor` of the service library. */
export const actorSchema = type({
  '+': 'reject',
  kind: "'person' | 'agent' | 'worker'",
  id: textSchemaText,
});

/** The title, topics and summary a record is filed under. */
export const recordValuesSchema = type({
  '+': 'reject',
  title: textSchemaText,
  topics: textSchemaText,
  summary: textSchemaText,
});

/** The values {@link recordValuesSchema} reads. */
export type PuniRecordValues = PuniDeepReadonly<typeof recordValuesSchema.infer>;

/** The run that made a document. */
export const runSchema = type({
  '+': 'reject',
  id: textSchemaText,
  startedAt: instantSchemaText,
  endedAt: instantSchemaText,
});

/** The WBS work item a run is about: its project at a revision, its work package and the work item. */
export const runSubjectSchema = type({
  '+': 'reject',
  projectId: textSchemaText,
  projectRevision: countFromZeroSchemaText,
  workPackageId: textSchemaText,
  workItemId: textSchemaText,
});

/**
 * The run that made a filed record, named so the record reads without the run's state file, which
 * is never filed: its id, its workflow, the digest of the workflow's description it started with,
 * the commit its workspace started at where it had one, when it started, and the WBS work item it
 * was about, when it was about one.
 */
export const runLinkSchema = type({
  '+': 'reject',
  id: textSchemaText,
  workflow: textSchemaText,
  definitionDigest: digestSchema,
  'startCommit?': commitSchema.or('undefined'),
  startedAt: instantSchemaText,
  'subject?': runSubjectSchema.or('undefined'),
});

/** A filed record's {@link runLinkSchema}, with when the run ended. */
export const endedRunLinkSchema = runLinkSchema.merge({ endedAt: instantSchemaText });

/** The run a filed record names, as {@link runLinkSchema} reads it. */
export type PuniRunLink = PuniDeepReadonly<typeof runLinkSchema.infer>;

const tokens = type(countFromZeroSchemaText).or("'missing'");

/** How a reply was made, as the engine's `PuniReplyOrigin`. */
const origin = type({ '+': 'reject', kind: "'handedOut'" }).or({
  '+': 'reject',
  kind: "'performed'",
  tries: type({
    '+': 'reject',
    strategy: textSchemaText,
    agent: textSchemaText,
    model: textSchemaText,
    'effort?': 'string | undefined',
    tokens: { '+': 'reject', input: tokens, output: tokens },
  }).array(),
});

/**
 * A reply as its document keeps it: the engine's `PuniReplyStamp`, under an id, with where and by whom
 * the reply was made. `host` is the id the run's env gives its host; `head` and `tree` are the
 * commit checked out and a digest of the working tree. Whole, so the run's own store can be deleted.
 */
export const replyStampSchema = type({
  '+': 'reject',
  id: replyStampIdSchema,
  node: textSchemaText,
  startedAt: instantSchemaText,
  endedAt: instantSchemaText,
  actor: actorSchema,
  host: textSchemaText,
  puni: textSchemaText,
  head: commitSchema,
  tree: digestSchema,
  made: origin,
  refusals: type({ '+': 'reject', code: "'unreadable' | 'schema'", made: origin })
    .or({ '+': 'reject', code: "'judge'", 'judged?': 'string | undefined', made: origin })
    .array(),
});

/** A reply as a document keeps it. */
export type PuniStoredReplyStamp = PuniDeepReadonly<typeof replyStampSchema.infer>;

/** `value` as a kept reply's stamp, or what is wrong with it. */
function judgeStamp(
  value: unknown,
): { readonly stamp: PuniStoredReplyStamp } | { readonly problem: string } {
  const judged = replyStampSchema(value);
  return judged instanceof type.errors ? { problem: judged.summary } : { stamp: judged };
}

/** The reply being taken: its kept stamp, and the time. */
export interface PuniStampedReplyTurn {
  readonly stamp: PuniStoredReplyStamp;
  readonly at: string;
}

const time = type(instantSchemaText);

/**
 * The turn of a reply of `node` to a document that has kept `kept` stamps: `given.stamp` under the
 * next id, and `given.at`; or why they cannot be used.
 */
export function judgeTurn(
  given: { readonly stamp: unknown; readonly at: unknown },
  node: string,
  kept: number,
): { readonly turn: PuniStampedReplyTurn } | { readonly problem: string } {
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
export const traceSchema = type({
  '+': 'reject',
  kind: "'goal' | 'question' | 'constraint' | 'requirement' | 'decision'",
  'id?': textSchemaText,
});

/** One look at a draft, whose `digest` names exactly what was seen. */
export const draftReviewSchema = type({
  '+': 'reject',
  digest: digestSchema,
  verdict: "'accept' | 'revise' | 'reject' | 'abandon'",
  'notes?': textSchemaText,
  by: actorSchema,
  at: instantSchemaText,
});

/** One look at a draft, as a document keeps it. */
export type PuniStoredDraftReview = PuniDeepReadonly<typeof draftReviewSchema.infer>;

/**
 * Why a draft is in force: its owner accepted it, or a committed settings file waived that. A
 * waiver lists the ids of the choices in the draft that cannot be undone, which nobody looked at.
 */
export const acceptanceSchema = type({
  '+': 'reject',
  kind: "'owner'",
  digest: digestSchema,
  by: actorSchema,
}).or({
  '+': 'reject',
  kind: "'waived'",
  settings: { '+': 'reject', path: textSchemaText, commit: commitSchema, digest: digestSchema },
  irreversible: type(textSchemaText).array(),
});

/** Why a draft is in force, as a document keeps it. */
export type PuniStoredAcceptance = PuniDeepReadonly<typeof acceptanceSchema.infer>;

/**
 * What every document of a drafted record holds beside its schema name and outcome. `settings` is
 * opaque, so a new setting needs no new version of the document.
 */
export const draftedFields = {
  '+': 'reject',
  revision: countFromZeroSchemaText,
  run: runSchema,
  derivedFrom: recordRefSchema,
  replaces: recordRefSchema.array(),
  settings: 'object',
  rounds: replyStampSchema.array(),
  reviews: draftReviewSchema.array(),
} as const;
