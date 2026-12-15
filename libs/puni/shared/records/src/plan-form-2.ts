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
  commitSchema,
  countFromZeroSchemaText,
  digestSchema,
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
 * A `plan` record's points, design and tasks, scores in percent, shape-checked; a draft has work
 * and scored points but no ended run. `records.plan` judges contents by shared-plan's `judgeForm2`.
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

/**
 * What a person can try once the leaf `after` is built: the screens and commands of the mockup it
 * `shows`, by their names there, what to `look` at, and the `commands` that start it.
 */
const tryAfter = type({
  '+': 'reject',
  after: number,
  shows: texts,
  look: textSchemaText,
  commands: texts,
});

/** The work of a plan made together, with what can be tried after which leaf. */
const filedDraftV8 = filedDraft.merge({ '+': 'reject', tries: tryAfter.array() });

/**
 * A mockup as it was approved: the `canvas` it was published on, at the `version` the person saw,
 * none for a pretend session; the `kit` installed in that canvas, the commit its tokens name, none
 * where it holds none; and each file's digest, the files being filed under the mockup's `digest`.
 */
const approvedMockup = type({
  '+': 'reject',
  'canvas?': {
    '+': 'reject',
    artifact: textSchemaText,
    version: textSchemaText,
    'kit?': commitSchema,
  },
  digest: digestSchema,
  files: type({ '+': 'reject', name: textSchemaText, digest: digestSchema }).array(),
});

/** The person's yes, and when they gave it; `digest` is that of the mockup or the summary they approved. */
const approval = draftReviewSchema.pick('by', 'at', 'digest');

const agreedParts = {
  '+': 'reject',
  understanding: textSchemaText,
  assumed: texts,
  learned: texts,
  approval,
} as const;

/**
 * What the person and PUNI agreed before the draft: the understanding, what was assumed and learned,
 * and the yes, given to the `mockup` or, where nothing was shown, to the `summary` of the
 * understanding, assumptions and readings. The choices are not here: they are the plan's points.
 */
const agreedSchema = type({ ...agreedParts, mockup: approvedMockup }).or({
  ...agreedParts,
  summary: textSchemaText,
});

/** What a plan made together holds of its interview and its yes. */
export type PuniPlanAgreed = PuniDeepReadonly<typeof agreedSchema.infer>;

/**
 * `puni.plan/8`, a plan made together with the person: `puni.plan/7` with what was agreed and what
 * can be tried. A plan that ended before its yes may hold nothing agreed.
 */
export const planForm2V8DataSchema = type({
  ...commonOf(percentages),
  schema: "'puni.plan/8'",
  outcome: "'accepted'",
  plan: filedDraftV8,
  acceptance: acceptanceSchema,
  agreed: agreedSchema,
})
  .or({
    ...commonOf(percentages),
    schema: "'puni.plan/8'",
    outcome: "'rejected'",
    plan: filedDraftV8,
    agreed: agreedSchema,
  })
  .or({
    ...commonOf(percentages),
    schema: "'puni.plan/8'",
    outcome: "'abandoned' | 'conflict'",
    reason: textSchemaText,
    'plan?': filedDraftV8,
    'agreed?': agreedSchema,
  })
  .or(
    type(commonOf(percentages))
      .omit('run')
      .merge({
        '+': 'reject',
        schema: "'puni.plan/8'",
        outcome: "'draft'",
        reshaped: 'false',
        rounds: type([]),
        reviews: type([]),
        plan: filedDraftV8,
        agreed: agreedSchema,
      }),
  );

/**
 * Whether `schema` names a version of a plan of form 2: `puni.plan/6`, whose scores are tenths and
 * shares, or `puni.plan/7` or `puni.plan/8`, whose scores are percentages; only a plan made together
 * with the person is `puni.plan/8`.
 */
export const isPlanForm2Schema = (
  schema: unknown,
): schema is 'puni.plan/6' | 'puni.plan/7' | 'puni.plan/8' =>
  schema === 'puni.plan/6' || schema === 'puni.plan/7' || schema === 'puni.plan/8';

/**
 * A filed form-2 draft or outcome of any version; one of `puni.plan/8` also holds what was agreed and
 * what can be tried. {@link inPercent} gives the scores as percentages across versions.
 */
export type PuniPlanForm2 = PuniDeepReadonly<
  | typeof planForm2DataSchema.infer
  | typeof planForm2V6DataSchema.infer
  | typeof planForm2V8DataSchema.infer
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

/** `value` as a plan of form 2 of any version, read by the version it names, or what is wrong with it. */
export function judgePlanForm2(
  value: unknown,
): { readonly document: PuniPlanForm2 } | { readonly problem: string } {
  const schema = isRecord(value) ? value['schema'] : undefined;
  const document =
    schema === 'puni.plan/6'
      ? planForm2V6DataSchema(value)
      : schema === 'puni.plan/8'
        ? planForm2V8DataSchema(value)
        : planForm2DataSchema(value);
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
 * `document`'s points and confidence with every score a percentage, for a judge to compare on one
 * scale: a `puni.plan/6` impact `n` becomes `n × 10`, its chances and confidences as
 * {@link percentOfShare}; the plan's confidence, derived from its points, is rounded as a new one.
 * A point's `history`, read by no judge, stays as filed; a digest is of the document as filed.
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
