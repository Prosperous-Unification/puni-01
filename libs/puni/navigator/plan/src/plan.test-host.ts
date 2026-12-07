import type { CheckoutFilesResource } from '@puni-monorepo/shared-checkout';
import type { RemoteRecords } from '@puni-monorepo/shared-records';
import { reviewDigest } from '@puni-monorepo/shared-plan';
import {
  type PlanSettings,
  planSettings,
  type ResolvedSettings,
} from '@puni-monorepo/shared-planning';
import {
  judgePlanDocument,
  type PlanDocument,
  type PlanDraft,
} from '@puni-monorepo/shared-records';

/** The records of a remote that has what the checkout holds. */
export const asInTheCheckout = (given: {
  checkoutFiles: CheckoutFilesResource;
}): RemoteRecords => ({
  read: (root, work) => work(given.checkoutFiles.open(root, 'system-records')),
});

/** The time every test reply is taken at. */
export const at = '2031-04-05T06:07:08.000Z';
/** A SHA-256, as a digest or a tree. */
export const hash = 'a'.repeat(64);
/** Who makes every test reply. */
export const actor = { kind: 'person', id: 'owner' } as const;

const { defaults } = planSettings;
/** Shipped settings with the stress test off, over which the owner accepts. */
export const settings: ResolvedSettings<PlanSettings> = {
  source: 'default',
  commit: null,
  digest: hash,
  overrides: {},
  values: { ...defaults, stress: { ...defaults.stress, enabled: false } },
};
/** Shipped settings: the stress test on, with one discovery run to keep tests short. */
export const stressed: ResolvedSettings<PlanSettings> = {
  ...settings,
  values: { ...defaults, stress: { ...defaults.stress, runs: 1 } },
};
/** `of`, as a committed file that waives acceptance gives them. */
export const waive = (of: ResolvedSettings<PlanSettings>): ResolvedSettings<PlanSettings> => ({
  ...of,
  source: 'dash/planning/plan/ours.json',
  commit: 'b'.repeat(40),
  values: { ...of.values, acceptance: 'waived' },
});

/** The stamp of a reply of `node`. */
export const stampOf = (node: string) => ({
  node,
  startedAt: at,
  endedAt: at,
  actor,
  host: 'a-host',
  puni: '1.0.0',
  head: 'abc1234',
  tree: hash,
  made: { kind: 'handedOut' },
  refusals: [],
});

type StoredItem = PlanDraft['workItems'][number];
/** A work item of a form 1 plan, its `type` and `priority` none when left out. */
export type WorkItem = Omit<StoredItem, 'type' | 'priority'> & {
  readonly type?: StoredItem['type'];
  readonly priority?: StoredItem['priority'];
};
/** The work of a form 1 plan, its work items as {@link WorkItem} gives them. */
export type Draft = Omit<PlanDraft, 'workItems'> & { readonly workItems: readonly WorkItem[] };

/** A leaf that passes every check, over any changes. */
export const leaf = (number: string, over: Partial<WorkItem> = {}): WorkItem => ({
  number,
  name: `It is ${number}`,
  notes: '',
  traces: [{ kind: 'requirement', id: 'R1' }],
  evidence: ['a test'],
  delivery: 'pr',
  estimates: [{ step: 'build', optimistic: 0.5, realistic: 1, pessimistic: 1.5 }],
  dependsOn: [],
  ...over,
});

/** A parent that passes every check, over any changes. */
export const parent = (number: string, over: Partial<WorkItem> = {}): WorkItem =>
  leaf(number, { traces: [], evidence: [], estimates: [], ...over });

/** A draft that passes every check, over any changes. */
export const draft = (over: Partial<Draft> = {}): Draft => ({
  record: { title: 'A title', topics: 'planning', summary: 'What it says.' },
  goal: 'Do it.',
  steps: [{ code: 'build', title: 'Build' }],
  estimating: {
    method: 'pert',
    pertWeights: { optimistic: 1, realistic: 4, pessimistic: 1 },
    rounding: 'exact',
    depReach: 'whole-item',
  },
  workItems: [leaf('010')],
  dispositions: [],
  openQuestions: [],
  ...over,
});

/** `plan` as a plan of form 1 holds it: a type or priority left out is none. */
export const stored = (plan: Draft): PlanDraft => ({
  ...plan,
  workItems: plan.workItems.map((entry) => ({
    ...entry,
    type: entry.type ?? null,
    priority: entry.priority ?? null,
  })),
});

/**
 * The data of a plan record of form 1 that a run filed for `plan` under `resolved`, with its stress
 * test off, or on and finding nothing. With acceptance waived, it is accepted with no review;
 * otherwise its owner gave `verdict` on what they were shown. A document that is not a plan
 * record throws.
 */
export function filed(
  plan: Draft,
  {
    resolved = settings,
    stress = 'off',
    verdict = 'accept',
  }: {
    readonly resolved?: ResolvedSettings<PlanSettings>;
    readonly stress?: 'off' | 'none found';
    readonly verdict?: 'accept' | 'reject';
  } = {},
): PlanDocument {
  const held = stored(plan);
  const digest = reviewDigest(held, []);
  const waived = resolved.values.acceptance === 'waived';
  const nodes = ['draft', ...(stress === 'off' ? [] : ['find']), ...(waived ? [] : ['review'])];
  const common = {
    schema: 'puni.plan/1',
    revision: 1,
    run: { id: 'run-2', startedAt: '2031-04-05T06:00:00.000Z', endedAt: at },
    derivedFrom: { path: 'nav/intents/2031-04-02-a.md', digest: hash },
    replaces: [],
    unchecked: [],
    settings: resolved,
    rounds: nodes.map((node, index) => ({ ...stampOf(node), id: `S${String(index + 1)}` })),
    reviews: waived ? [] : [{ digest, verdict, by: actor, at }],
    stress: stress === 'off' ? 'off' : { points: [] },
    plan: held,
  };
  const outcome = waived
    ? {
        outcome: 'accepted',
        acceptance: {
          kind: 'waived',
          settings: { path: resolved.source, commit: resolved.commit, digest: resolved.digest },
          irreversible: [],
        },
      }
    : verdict === 'accept'
      ? { outcome: 'accepted', acceptance: { kind: 'owner', digest, by: actor } }
      : { outcome: 'rejected' };
  const judged = judgePlanDocument({ ...common, ...outcome });
  if ('problem' in judged) throw new Error(`the fixture is no plan record: ${judged.problem}`);
  return judged.document;
}
