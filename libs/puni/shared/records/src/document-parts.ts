import { isRecord } from '@puni-monorepo/shared-checkout';
import { type } from 'arktype';

export type PuniDeepReadonly<Value> = Value extends readonly (infer Item)[]
  ? readonly PuniDeepReadonly<Item>[]
  : Value extends object
    ? { readonly [Key in keyof Value]: PuniDeepReadonly<Value[Key]> }
    : Value;

export const textSchemaText = 'string > 0';

export const instantSchemaText = 'string.date.iso';

export const countFromZeroSchemaText = 'number.integer >= 0';

export const commitSchema = type(/^[0-9a-f]{7,64}$/u);

export const digestSchema = type(/^[0-9a-f]{64}$/u);

export const questionIdSchema = type(/^Q[1-9]\d*$/u);

export const replyStampIdSchema = type(/^S[1-9]\d*$/u);

export const recordRefSchema = type({ '+': 'reject', path: textSchemaText, digest: digestSchema });

export const actorSchema = type({
  '+': 'reject',
  kind: "'person' | 'agent' | 'worker'",
  id: textSchemaText,
});

export const recordValuesSchema = type({
  '+': 'reject',
  title: textSchemaText,
  topics: textSchemaText,
  summary: textSchemaText,
});

export type PuniRecordValues = PuniDeepReadonly<typeof recordValuesSchema.infer>;

export const runSchema = type({
  '+': 'reject',
  id: textSchemaText,
  startedAt: instantSchemaText,
  endedAt: instantSchemaText,
});

export const runSubjectSchema = type({
  '+': 'reject',
  projectId: textSchemaText,
  projectRevision: countFromZeroSchemaText,
  workPackageId: textSchemaText,
  workItemId: textSchemaText,
});

/** Named so the record reads without the run's state file, which is never filed. */
export const runLinkSchema = type({
  '+': 'reject',
  id: textSchemaText,
  workflow: textSchemaText,
  definitionDigest: digestSchema,
  'startCommit?': commitSchema.or('undefined'),
  startedAt: instantSchemaText,
  'subject?': runSubjectSchema.or('undefined'),
});

export const endedRunLinkSchema = runLinkSchema.merge({ endedAt: instantSchemaText });

export type PuniRunLink = PuniDeepReadonly<typeof runLinkSchema.infer>;

const tokens = type(countFromZeroSchemaText).or("'missing'");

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

/** Whole, so the run's own store can be deleted. */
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

export type PuniStoredReplyStamp = PuniDeepReadonly<typeof replyStampSchema.infer>;

function judgeStamp(
  value: unknown,
): { readonly stamp: PuniStoredReplyStamp } | { readonly problem: string } {
  const judged = replyStampSchema(value);
  return judged instanceof type.errors ? { problem: judged.summary } : { stamp: judged };
}

export interface PuniStampedReplyTurn {
  readonly stamp: PuniStoredReplyStamp;
  readonly at: string;
}

const time = type(instantSchemaText);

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

export const traceSchema = type({
  '+': 'reject',
  kind: "'goal' | 'question' | 'constraint' | 'requirement' | 'decision'",
  'id?': textSchemaText,
});

export const draftReviewSchema = type({
  '+': 'reject',
  digest: digestSchema,
  verdict: "'accept' | 'revise' | 'reject' | 'abandon'",
  'notes?': textSchemaText,
  by: actorSchema,
  at: instantSchemaText,
});

export type PuniStoredDraftReview = PuniDeepReadonly<typeof draftReviewSchema.infer>;

/** A waiver lists the ids of the choices that cannot be undone, which nobody looked at. */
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

export type PuniStoredAcceptance = PuniDeepReadonly<typeof acceptanceSchema.infer>;

/** `settings` is opaque, so a new setting needs no new version of the document. */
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
