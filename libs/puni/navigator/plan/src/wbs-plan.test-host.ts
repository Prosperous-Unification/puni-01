import { pointsOf, reviewDigest } from '@puni-monorepo/shared-plan';
import type { PuniPlanDocument } from '@puni-monorepo/shared-records';
import {
  type PuniFixtureForm1Draft,
  draft,
  filed,
  leaf,
  parent,
  type PuniFixtureForm1WorkItem,
} from './plan.test-host';

/** The days of both steps of {@link treePlan}, and the tokens of the first. */
const figures = (days: number, tokens?: number) => [
  {
    step: 'build',
    optimistic: days / 2,
    realistic: days,
    pessimistic: days * 1.5,
    ...(tokens === undefined ? {} : { tokens }),
  },
  { step: 'review', optimistic: 0, realistic: 0.25, pessimistic: 0.5 },
];

/** A plan with parents, gaps between its numbers, and at least one of everything an export carries. */
export const treePlan = draft({
  record: { title: 'A tree', topics: 'planning', summary: 'What it says.' },
  steps: [
    { code: 'build', title: 'Build' },
    { code: 'review', title: 'Review' },
  ],
  workItems: [
    parent('010', { notes: 'The first part.', type: 'epic' }),
    leaf('010.9', { estimates: figures(1, 120_000), priority: 3, type: 'story' }),
    leaf('010.10', { estimates: figures(0.5, 0), dependsOn: ['010.9'] }),
    parent('030', { dependsOn: ['010'] }),
    parent('030.1', { type: ' story ' }),
    leaf('030.1.1', { estimates: figures(1) }),
    leaf('100', { estimates: figures(0.5), dependsOn: ['030', '010.10'], notes: 'One\ntwo.' }),
  ],
});

/** A plan of one item, estimated in every other way. */
export const singlePlan = draft({
  record: { title: 'A single item', topics: 'planning', summary: 'What it says.' },
  estimating: {
    method: 'pessimistic',
    pertWeights: { optimistic: 0, realistic: 0.5, pessimistic: 2 },
    rounding: 'floor',
    depReach: 'anchor-slice',
  },
});

/** Work items with a cycle that shows only between the leaves of two parents. */
export const cyclicItems: readonly PuniFixtureForm1WorkItem[] = [
  parent('010'),
  leaf('010.1', { dependsOn: ['020'] }),
  leaf('010.2'),
  parent('020'),
  leaf('020.1', { dependsOn: ['010'] }),
];

/** The data of the record of `plan`, which its owner accepted. */
export function accepted(
  plan: PuniFixtureForm1Draft,
): Extract<PuniPlanDocument, { outcome: 'accepted' }> {
  const document = filed(plan);
  if (document.outcome !== 'accepted') throw new Error('the fixture is not accepted');
  return document;
}

/** The data of the record of `plan` with `workItems` instead of its own, which no run would file. */
export function unchecked(
  plan: PuniFixtureForm1Draft,
  workItems: readonly PuniFixtureForm1WorkItem[],
) {
  const document = accepted(plan);
  const items = workItems.map((entry) => ({ type: null, priority: null, ...entry }));
  const held = { ...document.plan, workItems: items };
  const digest = reviewDigest(held, pointsOf(document.stress));
  const { acceptance } = document;
  return {
    ...document,
    plan: held,
    reviews: document.reviews.map((review) => ({ ...review, digest })),
    acceptance: acceptance.kind === 'owner' ? { ...acceptance, digest } : acceptance,
  };
}

/** The text of a plan record holding `document`, or no data. */
export function planRecord(document?: unknown): string {
  const block =
    document === undefined ? '' : `\n\`\`\`json puni-data\n${JSON.stringify(document)}\n\`\`\`\n`;
  return `---\npuni-doc-type: record\nkind: plan\n---\n\n# A plan\n${block}`;
}
