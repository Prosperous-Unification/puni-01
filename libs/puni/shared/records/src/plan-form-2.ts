import { isRecord } from '@puni-monorepo/shared-checkout';
import { pointStatusNames, relationKindNames } from '@puni-monorepo/shared-points';
import { type } from 'arktype';
import { impactSchemaText, shareSchemaText } from '@puni-monorepo/shared-points';
import {
  acceptanceSchema,
  countFromZeroSchemaText,
  recordRefSchema,
  draftReviewSchema,
  endedRunLinkSchema,
  runSchema,
  replyStampIdSchema,
  replyStampSchema,
  type PuniDeepReadonly,
  textSchemaText,
} from './document-parts';
import { draftFields, pointFields, resolutionFields, workItemFields } from './plan-document';

const texts = type(textSchemaText).array();
const none = type({ '+': 'reject', none: textSchemaText });

/** A point of a plan of form 2: one of form 1, with what it assumes, its earlier scores and what would reopen it. */
const planPoint = type({
  ...pointFields,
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
});

/** A relation a point holds to another: see `relationKinds` of `@puni-monorepo/shared-points`. */
const relation = type({
  '+': 'reject',
  kind: type.enumerated(...relationKindNames),
  to: textSchemaText,
  'option?': type(textSchemaText).or('undefined'),
  'toOption?': type(textSchemaText).or('undefined'),
  why: textSchemaText,
});

/** A point of a plan of form 2 from data version 3: one of version 2, with the relations it holds. */
const relatedPoint = planPoint.merge({ 'relations?': relation.array().or('undefined') });

/** A test a leaf adds, and what it proves. */
const test = type({ '+': 'reject', name: textSchemaText, proves: textSchemaText });

/** What a leaf's change proves, or why it needs no test. */
const tests = test.array().or(none);

/** The homes a leaf changes, each as `path` or `path#symbol`, or why it changes none. */
const docs = texts.or(none);

const workItem = type({
  ...workItemFields,
  traces: type({
    '+': 'reject',
    kind: "'goal' | 'point' | 'requirement' | 'component'",
    'id?': textSchemaText,
  }).array(),
  estimates: type({
    '+': 'reject',
    step: textSchemaText,
    optimistic: 'number >= 0',
    realistic: 'number >= 0',
    pessimistic: 'number >= 0',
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

/** How the work is done, for its owner to approve. */
const design = type({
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

/** The work of a plan of form 2, as an agent drafts it: scope, design, tasks and how they are reviewed. */
export const planForm2DraftSchema = type({
  ...draftFields,
  scope: { '+': 'reject', includes: texts, leavesOut: texts },
  design,
  workItems: workItem.array(),
  /** The template the final review of its build uses; a reshaped plan may name none. */
  'finalReview?': type({ '+': 'reject', id: textSchemaText, version: textSchemaText }),
  mayMerge: 'boolean',
});

const common = {
  '+': 'reject',
  schema: "'puni.plan/2'",
  revision: countFromZeroSchemaText,
  run: runSchema,
  replaces: recordRefSchema.array(),
  /** Whether it is an older plan in this form, whose missing parts say so. */
  reshaped: 'boolean',
  size: "'small' | 'normal' | 'risky'",
  settings: 'object',
  rounds: replyStampSchema.array(),
  reviews: draftReviewSchema.array(),
  points: planPoint.array(),
  confidence: shareSchemaText,
  calibration: {
    '+': 'reject',
    brier: { '+': 'reject', score: 'number | null', of: countFromZeroSchemaText },
    recommended: { '+': 'reject', hits: countFromZeroSchemaText, of: countFromZeroSchemaText },
  },
} as const;

/**
 * The data of a `plan` record, version 2: points, design and tasks in one. It checks shape alone;
 * `judgeForm2` of `@puni-monorepo/shared-plan` judges the rest, and from rules epoch 10 the records
 * rule `records.plan` runs it on every filed one that holds a plan, whatever its outcome.
 */
export const planForm2DataV2Schema = type({
  ...common,
  outcome: "'accepted'",
  plan: planForm2DraftSchema,
  acceptance: acceptanceSchema,
})
  .or({ ...common, outcome: "'rejected'", plan: planForm2DraftSchema })
  .or({
    ...common,
    outcome: "'abandoned' | 'conflict'",
    reason: textSchemaText,
    'plan?': planForm2DraftSchema,
  });

/** What a plan of form 2 keeps from data version 3: version 2's, its points holding relations. */
const common3 = { ...common, schema: "'puni.plan/3'", points: relatedPoint.array() } as const;

/** The points a part of the design rests on, by their ids, from data version 3. */
const restsOn = { 'points?': texts.or('undefined') } as const;

/** The design of a plan of form 2 from data version 3: its requirements and components may name the points they rest on. */
const design3 = design.merge({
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
});

/** The work of a plan of form 2 from data version 3: version 2's, with {@link design3}. */
const planForm3Draft = planForm2DraftSchema.merge({ design: design3 });

/**
 * The data of a `plan` record, version 3: a plan of form 2 whose points may hold relations to each
 * other, and whose requirements and components may name the points they rest on. It is judged as
 * version 2 is.
 */
export const planForm2DataV3Schema = type({
  ...common3,
  outcome: "'accepted'",
  plan: planForm3Draft,
  acceptance: acceptanceSchema,
})
  .or({ ...common3, outcome: "'rejected'", plan: planForm3Draft })
  .or({
    ...common3,
    outcome: "'abandoned' | 'conflict'",
    reason: textSchemaText,
    'plan?': planForm3Draft,
  });

/**
 * A point of a plan of form 2 from data version 4: one of version 3, whose resolution may have been
 * made by the run's agents under a delegation (`by: 'delegate'`).
 */
const delegatedPoint = relatedPoint.merge({
  'resolution?': type({ ...resolutionFields, by: "'owner' | 'rule' | 'delegate'" }).or('undefined'),
});

/** What a plan of form 2 keeps from data version 4: version 3's, its points those of {@link delegatedPoint}. */
const common4 = { ...common3, schema: "'puni.plan/4'", points: delegatedPoint.array() } as const;

/** The data of a `plan` record, version 4: a plan of form 2 whose points the run's agents may have resolved for its owner. */
export const planForm2DataV4Schema = type({
  ...common4,
  outcome: "'accepted'",
  plan: planForm3Draft,
  acceptance: acceptanceSchema,
})
  .or({ ...common4, outcome: "'rejected'", plan: planForm3Draft })
  .or({
    ...common4,
    outcome: "'abandoned' | 'conflict'",
    reason: textSchemaText,
    'plan?': planForm3Draft,
  });

/** A round of the run, as `S<n>` names it among the run's `rounds`. */
const roundId = replyStampIdSchema;

/**
 * A point of a plan of form 2 from data version 5: one of version 4, whose `status` is kept, whose
 * changes in the draft are `draftChanges`, and that names the round it was added in and the round
 * that made its resolution, where a reply made it.
 */
const linkedPoint = delegatedPoint.omit('inDraft', 'resolution').merge({
  status: type.enumerated(...pointStatusNames),
  'addedIn?': type(roundId).or('undefined'),
  'draftChanges?': texts.or('undefined'),
  'resolution?': type({
    ...resolutionFields,
    by: "'owner' | 'rule' | 'delegate'",
    'round?': type(roundId).or('undefined'),
  }).or('undefined'),
});

/** What a plan of form 2 keeps from data version 5: version 4's, its points those of {@link linkedPoint}. */
const common5 = { ...common4, schema: "'puni.plan/5'", points: linkedPoint.array() } as const;

/**
 * The data of a `plan` record, version 5: a plan of form 2 whose points keep their status and name
 * the rounds of its run that added and resolved them. `judgeForm2` of `@puni-monorepo/shared-plan`
 * checks each status against the point's other fields, and each round against the plan's rounds.
 */
export const planForm2DataV5Schema = type({
  ...common5,
  outcome: "'accepted'",
  plan: planForm3Draft,
  acceptance: acceptanceSchema,
})
  .or({ ...common5, outcome: "'rejected'", plan: planForm3Draft })
  .or({
    ...common5,
    outcome: "'abandoned' | 'conflict'",
    reason: textSchemaText,
    'plan?': planForm3Draft,
  });

/** What a plan of form 2 keeps from data version 6: version 5's, naming its run by {@link endedRunLinkSchema}. */
const common6 = { ...common5, schema: "'puni.plan/6'", run: endedRunLinkSchema } as const;

/**
 * The data of a `plan` record, version 6: one of version 5 that names its run's workflow, the
 * digest of that workflow's description, the commit it started at and the WBS work item it was
 * about, so the plan reads without the run's state file.
 */
export const planForm2DataV6Schema = type({
  ...common6,
  outcome: "'accepted'",
  plan: planForm3Draft,
  acceptance: acceptanceSchema,
})
  .or({ ...common6, outcome: "'rejected'", plan: planForm3Draft })
  .or({
    ...common6,
    outcome: "'abandoned' | 'conflict'",
    reason: textSchemaText,
    'plan?': planForm3Draft,
  });

/** The names a plan of form 2 gives in its `schema` field: one per data version it is filed under. */
export const planForm2SchemaNames = [
  'puni.plan/2',
  'puni.plan/3',
  'puni.plan/4',
  'puni.plan/5',
  'puni.plan/6',
] as const;

/** Whether `schema` names a data version of a plan of form 2. */
export const isPlanForm2Schema = (
  schema: unknown,
): schema is (typeof planForm2SchemaNames)[number] =>
  planForm2SchemaNames.some((name) => name === schema);

/** `document` as either data version of a plan of form 2 names it. */
type EitherVersion<Document> = Document extends unknown
  ? Omit<Document, 'schema'> & { readonly schema: (typeof planForm2SchemaNames)[number] }
  : never;

/**
 * A plan of form 2, of any of its data versions: version 2's points hold no relations, only from
 * version 4 are they resolved by `delegate`, only from version 5 do they keep a status and their
 * rounds, and only version 6 names more of its run than its id and times. Before version 5 a
 * point's changes in the draft are `inDraft`, kept as filed, since its acceptance names the digest
 * of the points as they were filed.
 */
export type PuniPlanForm2 = EitherVersion<
  PuniDeepReadonly<
    typeof planForm2DataV6Schema.infer extends infer Document
      ? Document extends { readonly points: readonly (infer Point)[] }
        ? Omit<Document, 'points' | 'run'> & {
            readonly run: typeof runSchema.infer &
              Partial<Omit<typeof endedRunLinkSchema.infer, keyof typeof runSchema.infer>>;
            readonly points: readonly (Omit<Point, 'status'> & {
              readonly status?: (typeof pointStatusNames)[number] | undefined;
              readonly inDraft?: readonly string[] | undefined;
            })[];
          }
        : never
      : never
  >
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

/** The work of a plan of form 2 of either data version, as {@link planForm3Draft} checks it. */
export type PuniPlanForm2Draft = PuniDeepReadonly<typeof planForm3Draft.infer>;

/** `value` as a plan of form 2, or what is wrong with it. */
export function judgePlanForm2(
  value: unknown,
): { readonly document: PuniPlanForm2 } | { readonly problem: string } {
  const schema = isRecord(value) ? value['schema'] : undefined;
  const document =
    schema === 'puni.plan/6'
      ? planForm2DataV6Schema(value)
      : schema === 'puni.plan/5'
        ? planForm2DataV5Schema(value)
        : schema === 'puni.plan/4'
          ? planForm2DataV4Schema(value)
          : schema === 'puni.plan/3'
            ? planForm2DataV3Schema(value)
            : planForm2DataV2Schema(value);
  return document instanceof type.errors ? { problem: document.summary } : { document };
}

/** The text a part says in a reshaped plan that its source lacks. */
export const notInSource = 'not in the plan it replaces';
