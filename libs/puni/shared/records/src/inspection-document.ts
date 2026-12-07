import { type } from 'arktype';
import {
  countFromOneSchemaText,
  impactSchemaText,
  shareSchemaText,
} from '@puni-monorepo/shared-points';
import {
  actorSchema,
  commitSchema,
  countFromZeroSchemaText,
  digestSchema,
  instantSchemaText,
  questionIdSchema,
  recordRefSchema,
  runSchema,
  replyStampSchema,
  replyStampIdSchema,
  type PuniDeepReadonly,
  textSchemaText,
} from './document-parts';

const factId = type(/^F[1-9]\d*$/u);
const optionId = type(/^Q[1-9]\d*\.[a-z]+$/u);

/** A plan that stays as it is is alone in a group to `keep`. */
const group = type({
  '+': 'reject',
  id: /^G[1-9]\d*$/u,
  sources: recordRefSchema.array(),
  'keep?': 'true',
});

const fact = type({
  '+': 'reject',
  id: factId,
  statement: textSchemaText,
  sources: type({
    '+': 'reject',
    kind: "'file' | 'record' | 'command' | 'url'",
    at: textSchemaText,
    'digest?': digestSchema,
    'lines?': textSchemaText,
    'observed?': textSchemaText,
  }).array(),
});

const option = type({
  '+': 'reject',
  id: optionId,
  text: textSchemaText,
  consequences: textSchemaText,
  'effect?': "'change' | 'none'",
  'reversible?': 'boolean',
  'groups?': group.array(),
});

/** The chance that a fully informed owner would choose each option, or another answer. */
const forecast = type({
  '+': 'reject',
  options: type({ '+': 'reject', option: optionId, chance: shareSchemaText }).array(),
  other: shareSchemaText,
});

const status = "'open' | 'answered' | 'invalidated' | 'assumed' | 'deferred' | 'moot'";

const question = type({
  '+': 'reject',
  id: questionIdSchema,
  text: textSchemaText,
  facts: factId.array(),
  assumes: optionId.array(),
  options: option.array(),
  'impact?': impactSchemaText,
  version: countFromOneSchemaText,
  'forecast?': forecast,
  'recommended?': optionId,
  'rationale?': textSchemaText,
  status,
  /** Kept while the question is invalidated; a deferral withdraws it. */
  'answer?': textSchemaText,
  'invalidatedBy?': textSchemaText,
  origin: "'round' | 'reassessment' | 'carried'",
  history: type({
    '+': 'reject',
    version: countFromOneSchemaText,
    forecast,
    stamp: replyStampIdSchema,
  }).array(),
});

const revision = type({
  '+': 'reject',
  question: questionIdSchema,
  kind: "'clarify' | 'add-option' | 'moot'",
  text: textSchemaText,
  'option?': option,
});

const ticket = type({
  '+': 'reject',
  number: countFromOneSchemaText,
  at: instantSchemaText,
  seed: 'number',
  shown: type({
    '+': 'reject',
    question: questionIdSchema,
    version: countFromOneSchemaText,
    rank: countFromOneSchemaText,
    suggested: 'boolean',
    audited: 'boolean',
  }).array(),
});

/** Kept as it came: one that is not applied may name what there is not. */
const answer = type({
  '+': 'reject',
  id: textSchemaText,
  ticket: 'number.integer',
  question: textSchemaText,
  version: 'number.integer',
  choice: type(textSchemaText).or('null'),
  other: type(textSchemaText).or('null'),
  'note?': textSchemaText,
  'forecast?': forecast,
  applied: 'boolean',
  'whyNot?': textSchemaText,
  by: actorSchema,
  at: instantSchemaText,
  stamp: replyStampIdSchema,
});

/** A `moved` checkout is only recorded and is never closed. */
const notice = type({
  '+': 'reject',
  kind: "'not-applied' | 'invalidated' | 'plan-changes' | 'stuck' | 'moved'",
  text: textSchemaText,
  'question?': questionIdSchema,
  'answer?': textSchemaText,
  'shown?': countFromOneSchemaText,
  'closedBy?': countFromOneSchemaText,
});

const reassessment = type({
  '+': 'reject',
  covers: type(textSchemaText).array(),
  revisions: revision.array(),
  dropped: revision.array(),
  changes: type({
    '+': 'reject',
    answer: textSchemaText,
    changesPlan: 'boolean',
    why: textSchemaText,
  }).array(),
  stamp: replyStampIdSchema,
});

/** Every question as it then was, so that each measure can be computed again. */
const round = type({
  '+': 'reject',
  number: countFromOneSchemaText,
  snapshot: type({
    '+': 'reject',
    question: questionIdSchema,
    version: countFromOneSchemaText,
    'impact?': impactSchemaText,
    'forecast?': forecast,
    'recommended?': optionId,
    status,
  }).array(),
  measures: {
    '+': 'reject',
    method: "'loss/1'",
    confidence: shareSchemaText,
    blockers: countFromZeroSchemaText,
    churn: shareSchemaText,
    discovery: shareSchemaText,
  },
  'direction?': { '+': 'reject', rationale: textSchemaText, risks: type(textSchemaText).array() },
  revisions: revision.array(),
  stamps: replyStampIdSchema.array(),
});

const hits = type({ '+': 'reject', hits: countFromZeroSchemaText, of: countFromZeroSchemaText });

const calibration = type({
  '+': 'reject',
  brier: { '+': 'reject', score: type('0 <= number <= 2').or('null'), of: countFromZeroSchemaText },
  audited: hits,
  unaudited: hits,
});

/** It checks shape alone: whether ids exist and figures follow from the answers is judged by the code that makes it. */
export const inspectionDocumentSchema = type({
  '+': 'reject',
  schema: "'puni.inspection/1'",
  revision: countFromZeroSchemaText,
  run: runSchema,
  goal: textSchemaText,
  commit: commitSchema,
  /** The working tree's digest when the run started; a later one that differs is a notice. */
  tree: digestSchema,
  settings: 'object',
  supersedes: recordRefSchema.array(),
  reconciles: recordRefSchema.array(),
  'carriedFrom?': recordRefSchema,
  facts: fact.array(),
  questions: question.array(),
  tickets: ticket.array(),
  answers: answer.array(),
  notices: notice.array(),
  reassessments: reassessment.array(),
  rounds: round.array(),
  stamps: replyStampSchema.array(),
  leftRounds: type({
    '+': 'reject',
    reason: "'threshold' | 'saturated' | 'plateau' | 'round-limit' | 'stuck' | 'gate'",
    afterRound: countFromZeroSchemaText,
  }).array(),
  assumptions: type({
    '+': 'reject',
    question: questionIdSchema,
    option: optionId,
    ifWrong: textSchemaText,
    reopenedBy: textSchemaText,
  }).array(),
  groups: group.array(),
  calibration,
  direction: 'string',
  /** By the owner's `finish` of a ticket, or by an agent when nobody is asked. */
  'decision?': {
    '+': 'reject',
    by: "'owner' | 'agent'",
    verdict: "'proceed' | 'reject' | 'abandon'",
    reason: textSchemaText,
    'ticket?': countFromOneSchemaText,
  },
  'conflict?': textSchemaText,
  outcome: "'concluded' | 'inconclusive' | 'rejected' | 'abandoned' | 'conflict'",
  'reason?': textSchemaText,
});

export type PuniInspectionDocument = PuniDeepReadonly<typeof inspectionDocumentSchema.infer>;

export function judgeInspectionDocument(
  value: unknown,
): { readonly document: PuniInspectionDocument } | { readonly problem: string } {
  const document = inspectionDocumentSchema(value);
  return document instanceof type.errors ? { problem: document.summary } : { document };
}
