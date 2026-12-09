import {
  countFromOneSchemaText,
  percentOfShare,
  percentOfTenths,
  type PuniWorkflowPoint,
  roundedPercent,
} from '@puni-monorepo/shared-points';
import { isRecord } from '@puni-monorepo/shared-checkout';
import { type } from 'arktype';
import { percentages, pointOf, type PuniPointScale, tenthsAndShares } from './point-schema';
import {
  acceptanceSchema,
  countFromZeroSchemaText,
  recordRefSchema,
  recordValuesSchema,
  draftReviewSchema,
  endedRunLinkSchema,
  replyStampSchema,
  type PuniDeepReadonly,
  textSchemaText,
} from './document-parts';

const texts = type(textSchemaText).array();
const none = type({ '+': 'reject', none: textSchemaText });
const number = type(/^\d+(?:\.\d+)*$/u);
const numbers = number.array();
const amount = 'number >= 0';

/** A test a leaf adds, and what it proves. */
const test = type({ '+': 'reject', name: textSchemaText, proves: textSchemaText });

/** What a leaf's change proves, or why it needs no test. */
const tests = test.array().or(none);

/** The homes a leaf changes, each as `path` or `path#symbol`, or why it changes none. */
const docs = texts.or(none);

const workItemOf = ({ share }: PuniPointScale) =>
  type({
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
      'confidence?': share,
    }).array(),
    /** The paths it changes. */
    touches: texts,
    'tests?': tests,
    'docs?': docs,
    /** What a `record` or an `operation` leaves that can be looked at. */
    'result?': textSchemaText,
  });

const workItem = workItemOf(percentages);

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

const draftFieldsOf = (scale: PuniPointScale) =>
  ({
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
    workItems: workItemOf(scale).array(),
    /** The template the final review of its build uses; a reshaped plan may name none. */
    'finalReview?': type({ '+': 'reject', id: textSchemaText, version: textSchemaText }),
    mayMerge: 'boolean',
  }) as const;

/** The work of a plan of form 2, as an agent drafts it: scope, design, tasks and how they are reviewed. */
export const planForm2DraftSchema = type({ ...draftFieldsOf(percentages), design: draftedDesign });

const restsOn = { 'points?': texts.or('undefined') } as const;

const filedDraftOf = (scale: PuniPointScale) =>
  type({ ...draftFieldsOf(scale), design: draftedDesign }).merge({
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

const filedDraft = filedDraftOf(percentages);

const commonOf = (scale: PuniPointScale) =>
  ({
    '+': 'reject',
    revision: countFromZeroSchemaText,
    run: endedRunLinkSchema,
    replaces: recordRefSchema.array(),
    /** Whether it is an older plan in this form, whose missing parts say so. */
    reshaped: 'boolean',
    size: "'small' | 'normal' | 'risky'",
    settings: 'object',
    rounds: replyStampSchema.array(),
    reviews: draftReviewSchema.array(),
    points: pointOf(scale).array(),
    confidence: scale.share,
    calibration: {
      '+': 'reject',
      brier: { '+': 'reject', score: 'number | null', of: countFromZeroSchemaText },
      recommended: { '+': 'reject', hits: countFromZeroSchemaText, of: countFromZeroSchemaText },
    },
  }) as const;

const form2DraftRecord = type(commonOf(percentages))
  .omit('run')
  .merge({
    '+': 'reject',
    schema: "'puni.plan/7'",
    outcome: "'draft'",
    reshaped: 'false',
    rounds: type([]),
    reviews: type([]),
    plan: filedDraft,
  });

/**
 * The data of a `plan` record: points, design and tasks in one, every score a percentage. It checks
 * shape. A draft has work and scored points without an ended run. The records rule `records.plan`
 * uses `judgeForm2` of `@puni-monorepo/shared-plan` to judge the contents.
 */
export const planForm2DataSchema = type({
  ...commonOf(percentages),
  schema: "'puni.plan/7'",
  outcome: "'accepted'",
  plan: filedDraft,
  acceptance: acceptanceSchema,
})
  .or({
    ...commonOf(percentages),
    schema: "'puni.plan/7'",
    outcome: "'rejected'",
    plan: filedDraft,
  })
  .or({
    ...commonOf(percentages),
    schema: "'puni.plan/7'",
    outcome: "'abandoned' | 'conflict'",
    reason: textSchemaText,
    'plan?': filedDraft,
  })
  .or(form2DraftRecord);

const filedDraftV6 = filedDraftOf(tenthsAndShares);

/** `puni.plan/6`, as plans were filed before every score was a percentage. */
export const planForm2V6DataSchema = type({
  ...commonOf(tenthsAndShares),
  schema: "'puni.plan/6'",
  outcome: "'accepted'",
  plan: filedDraftV6,
  acceptance: acceptanceSchema,
})
  .or({
    ...commonOf(tenthsAndShares),
    schema: "'puni.plan/6'",
    outcome: "'rejected'",
    plan: filedDraftV6,
  })
  .or({
    ...commonOf(tenthsAndShares),
    schema: "'puni.plan/6'",
    outcome: "'abandoned' | 'conflict'",
    reason: textSchemaText,
    'plan?': filedDraftV6,
  });

export const isPlanForm2Schema = (schema: unknown): schema is 'puni.plan/6' | 'puni.plan/7' =>
  schema === 'puni.plan/6' || schema === 'puni.plan/7';

/** A filed form-2 draft or outcome. {@link inPercent} gives the scores as percentages across versions. */
export type PuniPlanForm2 = PuniDeepReadonly<
  typeof planForm2DataSchema.infer | typeof planForm2V6DataSchema.infer
>;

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

/** `value` as a plan of form 2 of either version, or what is wrong with it. */
export function judgePlanForm2(
  value: unknown,
): { readonly document: PuniPlanForm2 } | { readonly problem: string } {
  const schema = isRecord(value) ? value['schema'] : undefined;
  const document = (schema === 'puni.plan/6' ? planForm2V6DataSchema : planForm2DataSchema)(value);
  return document instanceof type.errors ? { problem: document.summary } : { document };
}

function pointInPercent({
  impact,
  forecast,
  confidence,
  ...rest
}: PuniWorkflowPoint): PuniWorkflowPoint {
  return {
    ...rest,
    ...(impact === undefined ? {} : { impact: percentOfTenths(impact) }),
    ...(forecast === undefined
      ? {}
      : {
          forecast: forecast.map(({ option, chance }) => ({
            option,
            chance: percentOfShare(chance),
          })),
        }),
    ...(confidence === undefined ? {} : { confidence: percentOfShare(confidence) }),
  };
}

/**
 * The points and confidence of `document` with every score a percentage, for a judge to compare with
 * one scale. A `puni.plan/6` impact `n` becomes `n × 10`; its chances and confidences keep their
 * precision, so a threshold decides as it did; the plan's confidence, which its points derive, is
 * rounded as a new one is. A point's `history`, which no judge reads, stays as filed. A digest is
 * taken of the document as filed, never of this.
 */
export function inPercent({
  schema,
  points,
  confidence,
}: {
  readonly schema?: string | undefined;
  readonly points: readonly PuniWorkflowPoint[];
  readonly confidence?: number | undefined;
}): { readonly points: readonly PuniWorkflowPoint[]; readonly confidence?: number } {
  if (schema !== 'puni.plan/6')
    return { points, ...(confidence === undefined ? {} : { confidence }) };
  return {
    points: points.map(pointInPercent),
    ...(confidence === undefined ? {} : { confidence: roundedPercent(confidence) }),
  };
}

/** The text a part says in a reshaped plan that its source lacks. */
export const notInSource = 'not in the plan it replaces';
