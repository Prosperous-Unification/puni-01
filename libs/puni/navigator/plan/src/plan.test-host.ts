import type { PuniCheckoutFilesResource } from '@puni-monorepo/shared-checkout';
import type { PuniRemoteRecords } from '@puni-monorepo/shared-records';
import { reviewDigest } from '@puni-monorepo/shared-plan';
import {
  type PuniPlanSettings,
  planSettings,
  type PuniResolvedPlanningSettings,
} from '@puni-monorepo/shared-planning';
import {
  judgePlanDocument,
  type PuniPlanDocument,
  type PuniPlanDraft,
} from '@puni-monorepo/shared-records';

export const asInTheCheckout = (given: {
  checkoutFiles: PuniCheckoutFilesResource;
}): PuniRemoteRecords => ({
  read: (root, work) => work(given.checkoutFiles.open(root, 'system-records')),
});

export const at = '2031-04-05T06:07:08.000Z';
export const hash = 'a'.repeat(64);
export const actor = { kind: 'person', id: 'owner' } as const;

const { defaults } = planSettings;
export const settings: PuniResolvedPlanningSettings<PuniPlanSettings> = {
  source: 'default',
  commit: null,
  digest: hash,
  overrides: {},
  values: { ...defaults, stress: { ...defaults.stress, enabled: false } },
};
export const stressed: PuniResolvedPlanningSettings<PuniPlanSettings> = {
  ...settings,
  values: { ...defaults, stress: { ...defaults.stress, runs: 1 } },
};
export const waive = (
  of: PuniResolvedPlanningSettings<PuniPlanSettings>,
): PuniResolvedPlanningSettings<PuniPlanSettings> => ({
  ...of,
  source: 'nav/settings/plan/ours.json',
  commit: 'b'.repeat(40),
  values: { ...of.values, acceptance: 'waived' },
});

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

type StoredItem = PuniPlanDraft['workItems'][number];
export type PuniFixtureForm1WorkItem = Omit<StoredItem, 'type' | 'priority'> & {
  readonly type?: StoredItem['type'];
  readonly priority?: StoredItem['priority'];
};
export type PuniFixtureForm1Draft = Omit<PuniPlanDraft, 'workItems'> & {
  readonly workItems: readonly PuniFixtureForm1WorkItem[];
};

export const leaf = (
  number: string,
  over: Partial<PuniFixtureForm1WorkItem> = {},
): PuniFixtureForm1WorkItem => ({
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

export const parent = (
  number: string,
  over: Partial<PuniFixtureForm1WorkItem> = {},
): PuniFixtureForm1WorkItem => leaf(number, { traces: [], evidence: [], estimates: [], ...over });

export const draft = (over: Partial<PuniFixtureForm1Draft> = {}): PuniFixtureForm1Draft => ({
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

export const stored = (plan: PuniFixtureForm1Draft): PuniPlanDraft => ({
  ...plan,
  workItems: plan.workItems.map((entry) => ({
    ...entry,
    type: entry.type ?? null,
    priority: entry.priority ?? null,
  })),
});

export function filed(
  plan: PuniFixtureForm1Draft,
  {
    resolved = settings,
    stress = 'off',
    verdict = 'accept',
  }: {
    readonly resolved?: PuniResolvedPlanningSettings<PuniPlanSettings>;
    readonly stress?: 'off' | 'none found';
    readonly verdict?: 'accept' | 'reject';
  } = {},
): PuniPlanDocument {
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
