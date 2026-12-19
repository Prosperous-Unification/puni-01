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
  digestSchema,
  replyStampIdSchema,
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
const draftedTest = test.merge({
  '+': 'reject',
  'expect?': textSchemaText,
  'expectedCase?': textSchemaText,
});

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
export const planForm2DraftSchema = type({
  ...draftFieldsOf(percentages),
  design: draftedDesign,
  workItems: workItem.merge({ '+': 'reject', 'tests?': draftedTest.array().or(none) }).array(),
});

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

/** A personal instruction identifies its own reply round, including when it reserves the merge. */
const mergeDecision = type({
  '+': 'reject',
  by: "'puni' | 'person'",
  words: /\S/u,
  round: replyStampIdSchema,
});
export type PuniPlanMergeDecision = typeof mergeDecision.infer;

const planningProofs = type({
  '[string]': {
    '+': 'reject',
    identity: digestSchema,
    draft: digestSchema,
    round: replyStampIdSchema,
    'anchor?': textSchemaText,
  },
});
export type PuniPlanningProofs = PuniDeepReadonly<typeof planningProofs.infer>;

const endedFields = {
  ...commonOf(percentages),
  schema: "'puni.plan/8'",
  'mergeDecision?': mergeDecision,
  'approvedDesign?': { '+': 'reject', digest: digestSchema, round: replyStampIdSchema },
  'approvedInterview?': digestSchema,
  'proofs?': planningProofs,
} as const;
const acceptedFields = {
  outcome: "'accepted'",
  plan: filedDraft,
  acceptance: acceptanceSchema,
  agentAttempts: countFromZeroSchemaText,
  discoveryAttempts: countFromZeroSchemaText,
  stops: texts,
  acceptedDigest: digestSchema,
} as const;
const stoppedFields = {
  'agentAttempts?': countFromZeroSchemaText,
  'discoveryAttempts?': countFromZeroSchemaText,
  'stops?': texts,
  outcome: "'abandoned' | 'conflict'",
  'acceptedDigest?': digestSchema,
  reason: textSchemaText,
  'plan?': filedDraft,
} as const;

/** Version 8 binds a personal merge decision to the accepted draft and its approval evidence. */
export const planForm2V8DataSchema = type({ ...endedFields, ...acceptedFields }).or({
  ...endedFields,
  ...stoppedFields,
});

const deliveryTarget = {
  '+': 'reject',
  repository: textSchemaText,
  branch: textSchemaText,
} as const;
const version9 = { ...endedFields, schema: "'puni.plan/9'" } as const;

/** Version 9 requires the source repository and branch for accepted work. Stopped plans
 * may omit the target because they authorize no delivery. Personal instructions identify
 * their reply rounds, and the settings pin carries the standing grant and reservations.
 */
export const planForm2V9DataSchema = type({ ...version9, ...acceptedFields, deliveryTarget }).or({
  ...version9,
  ...stoppedFields,
  'deliveryTarget?': deliveryTarget,
});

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

/** Recognizes form-2 records from the historical score format through version 9's source delivery target. */
export const isPlanForm2Schema = (
  schema: unknown,
): schema is 'puni.plan/6' | 'puni.plan/7' | 'puni.plan/8' | 'puni.plan/9' =>
  schema === 'puni.plan/6' ||
  schema === 'puni.plan/7' ||
  schema === 'puni.plan/8' ||
  schema === 'puni.plan/9';

/**
 * A filed draft or outcome with the evidence its version records. Version 9 includes the
 * repository and branch used to resolve source merge authority. Narrow by schema to read them.
 * Use {@link inPercent} to compare scores across versions.
 */
export type PuniPlanForm2 = PuniDeepReadonly<
  | typeof planForm2DataSchema.infer
  | typeof planForm2V6DataSchema.infer
  | typeof planForm2V8DataSchema.infer
  | typeof planForm2V9DataSchema.infer
>;

/** A drafted leaf: `tests`/`docs` each a `list` or empty plus why `none`; no union (providers). */
const draftedWorkItem = workItem.omit('tests', 'docs').merge({
  '+': 'reject',
  'tests?': { '+': 'reject', list: draftedTest.array(), 'none?': textSchemaText },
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

/** Filed versions have two text fields per test. A qualified name binds its exact selector and
 * failure evidence together in the accepted draft digest. The prefix cannot begin a test path.
 */
function filedTestOf({ name, proves, expect, expectedCase }: typeof draftedTest.infer) {
  if (expect === undefined && expectedCase === undefined) return { name, proves };
  return { name: 'expect> ' + JSON.stringify({ name, expect, expectedCase }), proves };
}

/** `reply` as form-2 plan work (`tests`, `docs` list or `{ none }`), or the problem when both. */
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
    ...stored(
      rest.number,
      'tests',
      testsSaid && { ...testsSaid, list: testsSaid.list.map(filedTestOf) },
    ),
    ...stored(rest.number, 'docs', docsSaid),
  }));
  const [problem] = problems;
  return problem === undefined ? { draft: { ...reply, workItems } } : { problem };
}

/** A draft can declare the expected base diagnostic on a test. Filing binds that diagnostic
 * and its exact case to the selector in the accepted plan's digest.
 */
export type PuniPlanForm2Draft = PuniDeepReadonly<
  Omit<typeof filedDraft.infer, 'workItems'> & Pick<typeof planForm2DraftSchema.infer, 'workItems'>
>;

/** Reads a form-2 record using its filed schema so historical plans need no delivery target. */
export function judgePlanForm2(
  value: unknown,
): { readonly document: PuniPlanForm2 } | { readonly problem: string } {
  const schema = isRecord(value) ? value['schema'] : undefined;
  const document = (
    schema === 'puni.plan/6'
      ? planForm2V6DataSchema
      : schema === 'puni.plan/9'
        ? planForm2V9DataSchema
        : schema === 'puni.plan/8'
          ? planForm2V8DataSchema
          : planForm2DataSchema
  )(value);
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
 * `document` in percent for judges: `puni.plan/6` impact `n` → `n × 10`, chances, confidences by
 * {@link percentOfShare}, plan confidence re-derived, rounded; `history` (unjudged), digests as
 * filed.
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
