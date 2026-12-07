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

/** An answer a question offers: a point's option, with `groups` where it says which plans belong together. */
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

/** A question not scored yet has no impact and no forecast. */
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
  /** Why its impact is what it is, in the scorer's words. */
  'rationale?': textSchemaText,
  status,
  /** The owner's answer that stands, kept while the question is invalidated; a deferral withdraws it. */
  'answer?': textSchemaText,
  /** The answer that went against an option the question assumes. */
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

/**
 * What the interview showed, in this order: the questions it `suggested` to answer next, those it
 * added to be `audited`, and the others, which can be answered too.
 */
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

/** What the owner said, kept as it came: one that is not applied may name what there is not. */
const answer = type({
  '+': 'reject',
  id: textSchemaText,
  ticket: 'number.integer',
  question: textSchemaText,
  version: 'number.integer',
  choice: type(textSchemaText).or('null'),
  other: type(textSchemaText).or('null'),
  'note?': textSchemaText,
  /** What was forecast for the version the owner saw; absent where that was never shown. */
  'forecast?': forecast,
  applied: 'boolean',
  'whyNot?': textSchemaText,
  by: actorSchema,
  at: instantSchemaText,
  stamp: replyStampIdSchema,
});

/**
 * Something the owner must see. `shown` is the first ticket that showed it and `closedBy` the ticket
 * an answer or a `finish` closed it from. A `moved` checkout is only recorded and is never closed.
 */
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

/** One round: every question as it then was, so that each measure can be computed again. */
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
  /** Absent in a round that ended before anything was scored. */
  'direction?': { '+': 'reject', rationale: textSchemaText, risks: type(textSchemaText).array() },
  /** What it changed in the questions of earlier rounds. */
  revisions: revision.array(),
  stamps: replyStampIdSchema.array(),
});

const hits = type({ '+': 'reject', hits: countFromZeroSchemaText, of: countFromZeroSchemaText });

/** How good the forecasts were: the mean Brier score of `of` answers, and how often the recommendation was chosen. */
const calibration = type({
  '+': 'reject',
  brier: { '+': 'reject', score: type('0 <= number <= 2').or('null'), of: countFromZeroSchemaText },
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
  revision: countFromZeroSchemaText,
  run: runSchema,
  goal: textSchemaText,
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
  /** Empty where the run ended before it had one. */
  direction: 'string',
  /** What was decided: by the owner's `finish` of a ticket, or by an agent when nobody is asked. */
  'decision?': {
    '+': 'reject',
    by: "'owner' | 'agent'",
    verdict: "'proceed' | 'reject' | 'abandon'",
    reason: textSchemaText,
    'ticket?': countFromOneSchemaText,
  },
  /** What another record took while this one was filed. */
  'conflict?': textSchemaText,
  outcome: "'concluded' | 'inconclusive' | 'rejected' | 'abandoned' | 'conflict'",
  'reason?': textSchemaText,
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
