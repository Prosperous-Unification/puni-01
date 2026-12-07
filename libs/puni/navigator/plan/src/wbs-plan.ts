import {
  parentOf,
  type PuniPlanDraft,
  type PuniPlanForm2Draft,
} from '@puni-monorepo/shared-records';
import {
  neutralDirectory,
  neutralLists,
  neutralRow,
  neutralSettings,
  neutralStep,
  wbsPlanVersion,
} from './wbs-plan-defaults';

/** What an export reads of a plan of either form. */
export type PuniExportedPlan = Pick<PuniPlanDraft, 'record' | 'goal' | 'estimating' | 'steps'> & {
  readonly workItems: readonly PlannedItem[];
};

type PlannedItem = PuniPlanDraft['workItems'][number] | PuniPlanForm2Draft['workItems'][number];

/** What an export takes from outside the plan: the project it goes to, and when it is made. */
export interface PuniWbsPlanTarget {
  readonly budgetFactor: number;
  /** An IANA time zone. */
  readonly timezone: string;
  readonly exportedAt: Date;
}

/** The distance between siblings, which leaves room to put others between them. */
const positionGap = 10;

const stepId = (code: string) => `step-${code}`;
const itemId = (number: string) => `item-${number}`;
const typeId = (name: string) => `type-${name}`;

/** The names of the types of an item: none, or the one as the platform keeps it, trimmed. */
const typesOf = ({ type }: PlannedItem) => (type === null ? [] : [type.trim()]);

/** The place of `entry` among `workItems`, which are in tree order. */
function placeOf(entry: PlannedItem, workItems: readonly PlannedItem[]) {
  const parent = parentOf(entry.number);
  const siblings = workItems.filter(({ number }) => parentOf(number) === parent);
  return {
    parentId: parent === undefined ? null : itemId(parent),
    position: (siblings.indexOf(entry) + 1) * positionGap,
    frozenNumber: entry.number,
  };
}

/** What an item is estimated at, by step: the days, and the tokens where it says any. */
function figuresOf({ estimates }: PlannedItem) {
  const tokens = estimates.flatMap(({ step, tokens: count }) =>
    count === undefined ? [] : [[stepId(step), count] as const],
  );
  return {
    estimates: Object.fromEntries(
      estimates.map(({ step, optimistic, realistic, pessimistic }) => [
        stepId(step),
        { optimistic, realistic, pessimistic },
      ]),
    ),
    measures: tokens.length === 0 ? {} : { token_estimate: Object.fromEntries(tokens) },
  };
}

/**
 * The platform's import file of `plan`. Every id comes from a number, a code or a type, so one plan
 * always gives the same ids.
 */
export function wbsPlanOf(
  plan: PuniExportedPlan,
  { budgetFactor, timezone, exportedAt }: PuniWbsPlanTarget,
) {
  const { record, estimating, steps, workItems } = plan;
  const types = [...new Set(workItems.flatMap(typesOf))];
  return {
    document: {
      format: 'wbs-plan',
      version: wbsPlanVersion,
      exportedAt: exportedAt.toISOString(),
    },
    settings: {
      name: record.title,
      ...neutralSettings,
      estimateMethod: estimating.method,
      depReach: estimating.depReach,
      pertWeights: estimating.pertWeights,
      estimateRounding: estimating.rounding,
      timezone,
      budgetFactor,
    },
    ...neutralLists,
    directory: { ...neutralDirectory, types: types.map((name) => ({ id: typeId(name), name })) },
    steps: steps.map(({ code, title }, index) => ({
      id: stepId(code),
      code,
      name: title,
      position: (index + 1) * positionGap,
      ...neutralStep,
    })),
    workItems: workItems.map((entry) => ({
      id: itemId(entry.number),
      ...placeOf(entry, workItems),
      name: entry.name,
      notes: entry.notes,
      priority: entry.priority,
      typeIds: typesOf(entry).map(typeId),
      ...figuresOf(entry),
      dependsOn: entry.dependsOn.map(itemId),
      ...neutralRow,
    })),
  } as const;
}

/** The platform's import file of a plan. */
export type PuniWbsPlan = ReturnType<typeof wbsPlanOf>;
