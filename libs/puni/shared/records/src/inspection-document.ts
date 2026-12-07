import { type } from 'arktype';
import {
  actorSchema,
  commitSchema,
  countFromZeroSchema,
  digestSchema,
  impactSchema,
  instantSchema,
  ordinalSchema,
  questionIdSchema,
  recordRefSchema,
  runSchema,
  shareSchema,
  replyStampSchema,
  replyStampIdSchema,
  type PuniDeepReadonly,
  textSchema,
} from './document-parts';

const factId = type(/^F[1-9]\d*$/u);
const optionId = type(/^Q[1-9]\d*\.[a-z]+$/u);

/** Plans that belong together; a plan that stays as it is is alone in a group to `keep`. */
const group = type({
  '+': 'reject',
  id: /^G[1-9]\d*$/u,
  sources: recordRefSchema.array(),
  'keep?': 'true',
});

const fact = type({
  '+': 'reject',
  id: factId,
  statement: textSchema,
  sources: type({
    '+': 'reject',
    kind: "'file' | 'record' | 'command' | 'url'",
    at: textSchema,
    'digest?': digestSchema,
    'lines?': textSchema,
    'observed?': textSchema,
  }).array(),
});

/** An answer a question offers: a point's option, with `groups` where it says which plans belong together. */
const option = type({
  '+': 'reject',
  id: optionId,
  text: textSchema,
  consequences: textSchema,
  'effect?': "'change' | 'none'",
  'reversible?': 'boolean',
  'groups?': group.array(),
});

/** The chance that a fully informed owner would choose each option, or another answer. */
const forecast = type({
  '+': 'reject',
  options: type({ '+': 'reject', option: optionId, chance: shareSchema }).array(),
  other: shareSchema,
});

const status = "'open' | 'answered' | 'invalidated' | 'assumed' | 'deferred' | 'moot'";

/** A question not scored yet has no impact and no forecast. */
const question = type({
  '+': 'reject',
  id: questionIdSchema,
  text: textSchema,
  facts: factId.array(),
  assumes: optionId.array(),
  options: option.array(),
  'impact?': impactSchema,
  version: ordinalSchema,
  'forecast?': forecast,
  'recommended?': optionId,
  /** Why its impact is what it is, in the scorer's words. */
  'rationale?': textSchema,
  status,
  /** The owner's answer that stands, kept while the question is invalidated; a deferral withdraws it. */
  'answer?': textSchema,
  /** The answer that went against an option the question assumes. */
  'invalidatedBy?': textSchema,
  origin: "'round' | 'reassessment' | 'carried'",
  history: type({
    '+': 'reject',
    version: ordinalSchema,
    forecast,
    stamp: replyStampIdSchema,
  }).array(),
});

const revision = type({
  '+': 'reject',
  question: questionIdSchema,
  kind: "'clarify' | 'add-option' | 'moot'",
  text: textSchema,
  'option?': option,
});

/**
 * What the interview showed, in this order: the questions it `suggested` to answer next, those it
 * added to be `audited`, and the others, which can be answered too.
 */
const ticket = type({
  '+': 'reject',
  number: ordinalSchema,
  at: instantSchema,
  seed: 'number',
  shown: type({
    '+': 'reject',
    question: questionIdSchema,
    version: ordinalSchema,
    rank: ordinalSchema,
    suggested: 'boolean',
    audited: 'boolean',
  }).array(),
});

/** What the owner said, kept as it came: one that is not applied may name what there is not. */
const answer = type({
  '+': 'reject',
  id: textSchema,
  ticket: 'number.integer',
  question: textSchema,
  version: 'number.integer',
  choice: type(textSchema).or('null'),
  other: type(textSchema).or('null'),
  'note?': textSchema,
  /** What was forecast for the version the owner saw; absent where that was never shown. */
  'forecast?': forecast,
  applied: 'boolean',
  'whyNot?': textSchema,
  by: actorSchema,
  at: instantSchema,
  stamp: replyStampIdSchema,
});

/**
 * Something the owner must see. `shown` is the first ticket that showed it and `closedBy` the ticket
 * an answer or a `finish` closed it from. A `moved` checkout is only recorded and is never closed.
 */
const notice = type({
  '+': 'reject',
  kind: "'not-applied' | 'invalidated' | 'plan-changes' | 'stuck' | 'moved'",
  text: textSchema,
  'question?': questionIdSchema,
  'answer?': textSchema,
  'shown?': ordinalSchema,
  'closedBy?': ordinalSchema,
});

const reassessment = type({
  '+': 'reject',
  covers: type(textSchema).array(),
  revisions: revision.array(),
  dropped: revision.array(),
  changes: type({
    '+': 'reject',
    answer: textSchema,
    changesPlan: 'boolean',
    why: textSchema,
  }).array(),
  stamp: replyStampIdSchema,
});

/** One round: every question as it then was, so that each measure can be computed again. */
const round = type({
  '+': 'reject',
  number: ordinalSchema,
  snapshot: type({
    '+': 'reject',
    question: questionIdSchema,
    version: ordinalSchema,
    'impact?': impactSchema,
    'forecast?': forecast,
    'recommended?': optionId,
    status,
  }).array(),
  measures: {
    '+': 'reject',
    method: "'loss/1'",
    confidence: shareSchema,
    blockers: countFromZeroSchema,
    churn: shareSchema,
    discovery: shareSchema,
  },
  /** Absent in a round that ended before anything was scored. */
  'direction?': { '+': 'reject', rationale: textSchema, risks: type(textSchema).array() },
  /** What it changed in the questions of earlier rounds. */
  revisions: revision.array(),
  stamps: replyStampIdSchema.array(),
});

const hits = type({ '+': 'reject', hits: countFromZeroSchema, of: countFromZeroSchema });

/** How good the forecasts were: the mean Brier score of `of` answers, and how often the recommendation was chosen. */
const calibration = type({
  '+': 'reject',
  brier: { '+': 'reject', score: type('0 <= number <= 2').or('null'), of: countFromZeroSchema },
  audited: hits,
  unaudited: hits,
});

/**
 * The data of an `inspection` record, version 1: what was asked about a goal, what the owner
 * answered, and the direction it ended in. It checks shape alone: whether ids exist and figures
 * follow from the answers is judged by the code that makes it.
 */
export const inspectionDocumentSchema = type({
  '+': 'reject',
  schema: "'puni.inspection/1'",
  revision: countFromZeroSchema,
  run: runSchema,
  goal: textSchema,
  commit: commitSchema,
  /** The working tree's digest when the run started; a later one that differs is a notice. */
  tree: digestSchema,
  settings: 'object',
  supersedes: recordRefSchema.array(),
  /** The plans a reconciling inspection groups, as they were when the run started. */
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
    afterRound: countFromZeroSchema,
  }).array(),
  assumptions: type({
    '+': 'reject',
    question: questionIdSchema,
    option: optionId,
    ifWrong: textSchema,
    reopenedBy: textSchema,
  }).array(),
  groups: group.array(),
  calibration,
  /** Empty where the run ended before it had one. */
  direction: 'string',
  /** What was decided: by the owner's `finish` of a ticket, or by an agent when nobody is asked. */
  'decision?': {
    '+': 'reject',
    by: "'owner' | 'agent'",
    verdict: "'proceed' | 'reject' | 'abandon'",
    reason: textSchema,
    'ticket?': ordinalSchema,
  },
  /** What another record took while this one was filed. */
  'conflict?': textSchema,
  outcome: "'concluded' | 'inconclusive' | 'rejected' | 'abandoned' | 'conflict'",
  'reason?': textSchema,
});

/** The data of an `inspection` record. */
export type PuniInspectionDocument = PuniDeepReadonly<typeof inspectionDocumentSchema.infer>;

/** `value` as an inspection document, or what is wrong with it. */
export function judgeInspectionDocument(
  value: unknown,
): { readonly document: PuniInspectionDocument } | { readonly problem: string } {
  const document = inspectionDocumentSchema(value);
  return document instanceof type.errors ? { problem: document.summary } : { document };
}
