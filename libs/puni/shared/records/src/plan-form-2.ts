import {
  countFromOneSchemaText,
  impactSchemaText,
  pointStatusNames,
  relationKindNames,
  shareSchemaText,
} from '@puni-monorepo/shared-points';
import { type } from 'arktype';
import {
  acceptanceSchema,
  countFromZeroSchemaText,
  recordRefSchema,
  recordValuesSchema,
  draftReviewSchema,
  endedRunLinkSchema,
  replyStampIdSchema,
  replyStampSchema,
  type PuniDeepReadonly,
  textSchemaText,
} from './document-parts';

const texts = type(textSchemaText).array();
const none = type({ '+': 'reject', none: textSchemaText });
const number = type(/^\d+(?:\.\d+)*$/u);
const numbers = number.array();
const amount = 'number >= 0';

const roundId = replyStampIdSchema;

/** A relation a point holds to another: see `relationKinds` of `@puni-monorepo/shared-points`. */
const relation = type({
  '+': 'reject',
  kind: type.enumerated(...relationKindNames),
  to: textSchemaText,
  'option?': type(textSchemaText).or('undefined'),
  'toOption?': type(textSchemaText).or('undefined'),
  why: textSchemaText,
});

/** Unlike the plan's other parts, it ignores a key it does not declare, as it did when plans of this version were filed. */
const point = type({
  id: /^f-[1-9]\d*$/u,
  kind: "'bug' | 'improvement' | 'decision' | 'question'",
  title: textSchemaText,
  criteria: texts,
  evidence: texts,
  options: type({
    '+': 'reject',
    id: textSchemaText,
    text: textSchemaText,
    consequences: textSchemaText,
    effect: "'change' | 'none'",
    reversible: 'boolean',
  }).array(),
  'impact?': type(impactSchemaText).or('undefined'),
  'rationale?': 'string | undefined',
  'forecast?': type({ '+': 'reject', option: textSchemaText, chance: shareSchemaText })
    .array()
    .or('undefined'),
  'recommended?': 'string | undefined',
  'confidence?': type(shareSchemaText).or('undefined'),
  'reopened?': 'string | undefined',
  'verification?': type({
    '+': 'reject',
    holds: 'boolean',
    evidence: textSchemaText,
    draft: textSchemaText,
  }).or('undefined'),
  'assumes?': type({ '+': 'reject', point: textSchemaText, option: textSchemaText })
    .array()
    .or('undefined'),
  'history?': type({
    '+': 'reject',
    impact: impactSchemaText,
    forecast: type({ '+': 'reject', option: textSchemaText, chance: shareSchemaText }).array(),
  })
    .array()
    .or('undefined'),
  'reopenedBy?': 'string | undefined',
  'relations?': relation.array().or('undefined'),
  status: type.enumerated(...pointStatusNames),
  'addedIn?': type(roundId).or('undefined'),
  'draftChanges?': texts.or('undefined'),
  'resolution?': type({
    '+': 'reject',
    outcome: "'chosen' | 'other' | 'dismissed' | 'deferred' | 'noted'",
    'option?': 'string | undefined',
    'text?': 'string | undefined',
    effect: "'change' | 'none'",
    'undo?': 'true | undefined',
    'removed?': texts.or('undefined'),
    'replaces?': texts.or('undefined'),
    reason: textSchemaText,
    by: "'owner' | 'rule' | 'delegate'",
    'round?': type(roundId).or('undefined'),
  }).or('undefined'),
});

/** A test a leaf adds, and what it proves. */
const test = type({ '+': 'reject', name: textSchemaText, proves: textSchemaText });

/** What a leaf's change proves, or why it needs no test. */
const tests = test.array().or(none);

/** The homes a leaf changes, each as `path` or `path#symbol`, or why it changes none. */
const docs = texts.or(none);

const workItem = type({
  '+': 'reject',
  number,
  name: textSchemaText,
  type: type(textSchemaText).or('null'),
  notes: 'string',
  evidence: texts,
  delivery: "'pr' | 'record' | 'operation'",
  dependsOn: numbers,
  priority: type(countFromOneSchemaText).or('null'),
  traces: type({
    '+': 'reject',
    kind: "'goal' | 'point' | 'requirement' | 'component'",
    'id?': textSchemaText,
  }).array(),
  estimates: type({
    '+': 'reject',
    step: textSchemaText,
    optimistic: amount,
    realistic: amount,
    pessimistic: amount,
    'tokens?': countFromZeroSchemaText,
    /** The chance that its time lies between its least and greatest estimate. */
    'confidence?': shareSchemaText,
  }).array(),
  /** The paths it changes. */
  touches: texts,
  'tests?': tests,
  'docs?': docs,
  /** What a `record` or an `operation` leaves that can be looked at. */
  'result?': textSchemaText,
});

const draftedDesign = type({
  '+': 'reject',
  overview: textSchemaText,
  requirements: type({
    '+': 'reject',
    id: textSchemaText,
    text: textSchemaText,
    scenarios: texts,
  }).array(),
  components: type({
    '+': 'reject',
    id: textSchemaText,
    purpose: textSchemaText,
    paths: texts,
  }).array(),
  interfaces: texts,
  risks: texts,
  leftOut: texts,
});

const draftFields = {
  '+': 'reject',
  record: recordValuesSchema,
  goal: textSchemaText,
  steps: type({ '+': 'reject', code: textSchemaText, title: textSchemaText }).array(),
  estimating: {
    '+': 'reject',
    method: "'pert' | 'optimistic' | 'realistic' | 'pessimistic'",
    pertWeights: { '+': 'reject', optimistic: amount, realistic: amount, pessimistic: amount },
    rounding: "'exact' | 'floor' | 'round' | 'ceil'",
    depReach: "'whole-item' | 'anchor-slice'",
  },
  dispositions: type({
    '+': 'reject',
    from: { '+': 'reject', ref: recordRefSchema, 'workItem?': number },
    outcome: "'became' | 'dropped' | 'done'",
    items: numbers,
    reason: textSchemaText,
  }).array(),
  scope: { '+': 'reject', includes: texts, leavesOut: texts },
  workItems: workItem.array(),
  /** The template the final review of its build uses; a reshaped plan may name none. */
  'finalReview?': type({ '+': 'reject', id: textSchemaText, version: textSchemaText }),
  mayMerge: 'boolean',
} as const;

/** The work of a plan of form 2, as an agent drafts it: scope, design, tasks and how they are reviewed. */
export const planForm2DraftSchema = type({ ...draftFields, design: draftedDesign });

const restsOn = { 'points?': texts.or('undefined') } as const;

const filedDraft = planForm2DraftSchema.merge({
  design: draftedDesign.merge({
    requirements: type({
      '+': 'reject',
      id: textSchemaText,
      text: textSchemaText,
      scenarios: texts,
      ...restsOn,
    }).array(),
    components: type({
      '+': 'reject',
      id: textSchemaText,
      purpose: textSchemaText,
      paths: texts,
      ...restsOn,
    }).array(),
  }),
});

const common = {
  '+': 'reject',
  schema: "'puni.plan/6'",
  revision: countFromZeroSchemaText,
  run: endedRunLinkSchema,
  replaces: recordRefSchema.array(),
  /** Whether it is an older plan in this form, whose missing parts say so. */
  reshaped: 'boolean',
  size: "'small' | 'normal' | 'risky'",
  settings: 'object',
  rounds: replyStampSchema.array(),
  reviews: draftReviewSchema.array(),
  points: point.array(),
  confidence: shareSchemaText,
  calibration: {
    '+': 'reject',
    brier: { '+': 'reject', score: 'number | null', of: countFromZeroSchemaText },
    recommended: { '+': 'reject', hits: countFromZeroSchemaText, of: countFromZeroSchemaText },
  },
} as const;

/**
 * The data of a `plan` record: points, design and tasks in one. It checks shape alone;
 * `judgeForm2` of `@puni-monorepo/shared-plan` judges the rest, and the records rule `records.plan`
 * runs it on every filed one that holds a plan, whatever its outcome.
 */
export const planForm2DataSchema = type({
  ...common,
  outcome: "'accepted'",
  plan: filedDraft,
  acceptance: acceptanceSchema,
})
  .or({ ...common, outcome: "'rejected'", plan: filedDraft })
  .or({
    ...common,
    outcome: "'abandoned' | 'conflict'",
    reason: textSchemaText,
    'plan?': filedDraft,
  });

export const isPlanForm2Schema = (schema: unknown): schema is 'puni.plan/6' =>
  schema === 'puni.plan/6';

export type PuniPlanForm2 = PuniDeepReadonly<typeof planForm2DataSchema.infer>;

/**
 * A leaf as an agent drafts it: its `tests` and `docs` are each a `list`, or an empty one and `none`
 * with why. A reply schema then holds no union, which some providers cannot take.
 */
const draftedWorkItem = workItem.omit('tests', 'docs').merge({
  '+': 'reject',
  'tests?': { '+': 'reject', list: test.array(), 'none?': textSchemaText },
  'docs?': { '+': 'reject', list: texts, 'none?': textSchemaText },
});

/** The work of a plan of form 2 as the `plan` workflow's `draft` step replies with it. */
export const planForm2DraftReplySchema = planForm2DraftSchema
  .omit('workItems')
  .merge({ '+': 'reject', workItems: draftedWorkItem.array() });

/** A list a drafted leaf gives, or an empty one and why it has none. */
interface Said<Item> {
  readonly list: readonly Item[];
  readonly none?: string | undefined;
}

/**
 * `reply` as the work of a plan of form 2, each leaf's `tests` and `docs` the list or `{ none }`;
 * or the problem, when a leaf gives both a list and why it has none.
 */
export function draftOfReply(
  reply: typeof planForm2DraftReplySchema.infer,
): { readonly draft: PuniPlanForm2Draft } | { readonly problem: string } {
  const problems: string[] = [];
  const stored = <Item>(number: string, name: string, said: Said<Item> | undefined) => {
    if (said === undefined) return {};
    if (said.none === undefined) return { [name]: said.list };
    if (said.list.length > 0) {
      problems.push(`the leaf ${number} gives ${name} and says why it has none`);
    }
    return { [name]: { none: said.none } };
  };
  const workItems = reply.workItems.map(({ tests: testsSaid, docs: docsSaid, ...rest }) => ({
    ...rest,
    ...stored(rest.number, 'tests', testsSaid),
    ...stored(rest.number, 'docs', docsSaid),
  }));
  const [problem] = problems;
  return problem === undefined ? { draft: { ...reply, workItems } } : { problem };
}

export type PuniPlanForm2Draft = PuniDeepReadonly<typeof filedDraft.infer>;

/** `value` as a plan of form 2, or what is wrong with it. */
export function judgePlanForm2(
  value: unknown,
): { readonly document: PuniPlanForm2 } | { readonly problem: string } {
  const document = planForm2DataSchema(value);
  return document instanceof type.errors ? { problem: document.summary } : { document };
}

/** The text a part says in a reshaped plan that its source lacks. */
export const notInSource = 'not in the plan it replaces';
