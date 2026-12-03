import { type } from 'arktype';
import {
  actor,
  commit,
  count,
  digest,
  impact,
  instant,
  ordinal,
  questionId,
  recordRef,
  run,
  share,
  stamp,
  stampId,
  type Stored,
  text,
} from './document-parts';

const factId = type(/^F[1-9]\d*$/u);
const optionId = type(/^Q[1-9]\d*\.[a-z]+$/u);

/** Plans that belong together; a plan that stays as it is is alone in a group to `keep`. */
const group = type({
  '+': 'reject',
  id: /^G[1-9]\d*$/u,
  sources: recordRef.array(),
  'keep?': 'true',
});

const fact = type({
  '+': 'reject',
  id: factId,
  statement: text,
  sources: type({
    '+': 'reject',
    kind: "'file' | 'record' | 'command' | 'url'",
    at: text,
    'digest?': digest,
    'lines?': text,
    'observed?': text,
  }).array(),
});

/** An answer a question offers: a point's option, with `groups` where it says which plans belong together. */
const option = type({
  '+': 'reject',
  id: optionId,
  text,
  consequences: text,
  'effect?': "'change' | 'none'",
  'reversible?': 'boolean',
  'groups?': group.array(),
});

/** The chance that a fully informed owner would choose each option, or another answer. */
const forecast = type({
  '+': 'reject',
  options: type({ '+': 'reject', option: optionId, chance: share }).array(),
  other: share,
});

const status = "'open' | 'answered' | 'invalidated' | 'assumed' | 'deferred' | 'moot'";

/** A question not scored yet has no impact and no forecast. */
const question = type({
  '+': 'reject',
  id: questionId,
  text,
  facts: factId.array(),
  assumes: optionId.array(),
  options: option.array(),
  'impact?': impact,
  version: ordinal,
  'forecast?': forecast,
  'recommended?': optionId,
  status,
  /** The answer that went against an option the question assumes. */
  'invalidatedBy?': text,
  origin: "'round' | 'reassessment' | 'carried'",
  history: type({ '+': 'reject', version: ordinal, forecast, stamp: stampId }).array(),
});

const revision = type({
  '+': 'reject',
  question: questionId,
  kind: "'clarify' | 'add-option' | 'moot'",
  text,
  'option?': option,
});

/** What the interview showed, in this order; an `audited` question is one it would have skipped. */
const ticket = type({
  '+': 'reject',
  number: ordinal,
  at: instant,
  seed: 'number',
  shown: type({
    '+': 'reject',
    question: questionId,
    version: ordinal,
    rank: ordinal,
    audited: 'boolean',
  }).array(),
});

const answer = type({
  '+': 'reject',
  id: text,
  ticket: ordinal,
  question: questionId,
  version: ordinal,
  choice: optionId.or('null'),
  other: type(text).or('null'),
  'note?': text,
  /** What was forecast for the version the owner saw. */
  forecast,
  applied: 'boolean',
  'whyNot?': text,
  by: actor,
  at: instant,
  stamp: stampId,
});

/** Something the owner must see; a ticket that named it and was answered closes it. */
const notice = type({
  '+': 'reject',
  text,
  'question?': questionId,
  'answer?': text,
  'closedBy?': ordinal,
});

const reassessment = type({
  '+': 'reject',
  covers: type(text).array(),
  revisions: revision.array(),
  dropped: revision.array(),
  changes: type({ '+': 'reject', answer: text, changesPlan: 'boolean', why: text }).array(),
  stamp: stampId,
});

/** One round: every question as it then was, so that each measure can be computed again. */
const round = type({
  '+': 'reject',
  number: ordinal,
  snapshot: type({
    '+': 'reject',
    question: questionId,
    version: ordinal,
    'impact?': impact,
    'forecast?': forecast,
    'recommended?': optionId,
    status,
  }).array(),
  measures: {
    '+': 'reject',
    method: "'loss/1'",
    confidence: share,
    blockers: count,
    churn: share,
    discovery: share,
  },
  /** Absent in a round that ended before anything was scored. */
  'direction?': { '+': 'reject', rationale: text, risks: type(text).array() },
  stamps: stampId.array(),
});

const hits = type({ '+': 'reject', hits: count, of: count });

/** How good the forecasts were: the mean Brier score of `of` answers, and how often the recommendation was chosen. */
const calibration = type({
  '+': 'reject',
  brier: { '+': 'reject', score: type('0 <= number <= 2').or('null'), of: count },
  audited: hits,
  unaudited: hits,
});

/**
 * The data of an `inspection` record, version 1: what was asked about a goal, what the owner
 * answered, and the direction it ended in. It checks shape alone: whether ids exist and figures
 * follow from the answers is judged by the code that makes it.
 */
export const inspectionDocument = type({
  '+': 'reject',
  schema: "'puni.inspection/1'",
  revision: count,
  run,
  goal: text,
  commit,
  settings: 'object',
  supersedes: recordRef.array(),
  'carriedFrom?': recordRef,
  facts: fact.array(),
  questions: question.array(),
  tickets: ticket.array(),
  answers: answer.array(),
  notices: notice.array(),
  reassessments: reassessment.array(),
  rounds: round.array(),
  stamps: stamp.array(),
  leftRounds: type({
    '+': 'reject',
    reason: "'threshold' | 'saturated' | 'plateau' | 'round-limit' | 'stuck' | 'gate'",
    afterRound: count,
  }).array(),
  assumptions: type({
    '+': 'reject',
    question: questionId,
    option: optionId,
    ifWrong: text,
    reopenedBy: text,
  }).array(),
  groups: group.array(),
  calibration,
  /** Empty where the run ended before it had one. */
  direction: 'string',
  outcome: "'concluded' | 'inconclusive' | 'rejected' | 'abandoned' | 'conflict'",
  'reason?': text,
});

/** The data of an `inspection` record. */
export type InspectionDocument = Stored<typeof inspectionDocument.infer>;
