import { type } from 'arktype';

export type PuniDeepReadonly<Value> = Value extends readonly (infer Item)[]
  ? readonly PuniDeepReadonly<Item>[]
  : Value extends object
    ? { readonly [Key in keyof Value]: PuniDeepReadonly<Value[Key]> }
    : Value;

export const textSchemaText = 'string > 0';

const instantSchemaText = 'string.date.iso';

export const countFromZeroSchemaText = 'number.integer >= 0';

export const commitSchema = type(/^[0-9a-f]{7,64}$/u);

export const digestSchema = type(/^[0-9a-f]{64}$/u);

export const replyStampIdSchema = type(/^S[1-9]\d*$/u);

export const recordRefSchema = type({ '+': 'reject', path: textSchemaText, digest: digestSchema });

const actorSchema = type({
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

const runSubjectSchema = type({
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
