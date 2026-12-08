import type { PuniCheckoutFilesResource } from '@puni-monorepo/shared-checkout';
import type { PuniRemoteRecords } from '@puni-monorepo/shared-records';
import { acceptedForm2Digest } from '@puni-monorepo/shared-plan';
import {
  type PuniPlanSettings,
  planSettings,
  type PuniResolvedPlanningSettings,
} from '@puni-monorepo/shared-planning';
import {
  judgePlanForm2,
  type PuniPlanForm2,
  type PuniPlanForm2Draft,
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

type StoredItem = PuniPlanForm2Draft['workItems'][number];
export type PuniFixtureWorkItem = Omit<StoredItem, 'type' | 'priority'> & {
  readonly type?: StoredItem['type'];
  readonly priority?: StoredItem['priority'];
};
export type PuniFixtureDraft = Omit<PuniPlanForm2Draft, 'workItems'> & {
  readonly workItems: readonly PuniFixtureWorkItem[];
};

export const leaf = (
  number: string,
  over: Partial<PuniFixtureWorkItem> = {},
): PuniFixtureWorkItem => ({
  number,
  name: `It is ${number}`,
  notes: '',
  traces: [{ kind: 'goal' }],
  evidence: ['a test'],
  delivery: 'pr',
  estimates: [{ step: 'build', optimistic: 0.5, realistic: 1, pessimistic: 1.5 }],
  dependsOn: [],
  touches: ['src/a.ts'],
  tests: [{ name: 'src/a.test.ts', proves: 'it is' }],
  docs: ['src/a.ts#a'],
  ...over,
});

export const parent = (
  number: string,
  over: Partial<PuniFixtureWorkItem> = {},
): PuniFixtureWorkItem => leaf(number, { traces: [], evidence: [], estimates: [], ...over });

export const draft = (over: Partial<PuniFixtureDraft> = {}): PuniFixtureDraft => ({
  record: { title: 'A title', topics: 'planning', summary: 'What it says.' },
  goal: 'Do it.',
  scope: { includes: ['It.'], leavesOut: [] },
  design: {
    overview: 'It.',
    requirements: [],
    components: [],
    interfaces: [],
    risks: [],
    leftOut: [],
  },
  steps: [{ code: 'build', title: 'Build' }],
  estimating: {
    method: 'pert',
    pertWeights: { optimistic: 1, realistic: 4, pessimistic: 1 },
    rounding: 'exact',
    depReach: 'whole-item',
  },
  workItems: [leaf('010')],
  dispositions: [],
  finalReview: { id: 'code-quality', version: '1' },
  mayMerge: false,
  ...over,
});

export const stored = (plan: PuniFixtureDraft): PuniPlanForm2Draft => ({
  ...plan,
  workItems: plan.workItems.map((entry) => ({
    ...entry,
    type: entry.type ?? null,
    priority: entry.priority ?? null,
  })),
});

export const acceptedDigest = (plan: PuniPlanForm2Draft): string =>
  acceptedForm2Digest({
    plan: JSON.parse(JSON.stringify(plan)) as PuniPlanForm2Draft,
    points: [],
    replaces: [],
    reshaped: false,
    size: 'normal',
  });

export function filed(
  plan: PuniFixtureDraft,
  {
    resolved = settings,
    verdict = 'accept',
  }: {
    readonly resolved?: PuniResolvedPlanningSettings<PuniPlanSettings>;
    readonly verdict?: 'accept' | 'reject';
  } = {},
): PuniPlanForm2 {
  const held = stored(plan);
  const digest = acceptedDigest(held);
  const waived = resolved.values.acceptance === 'waived';
  const nodes = ['draft', ...(waived ? [] : ['review'])];
  const common = {
    schema: 'puni.plan/7',
    revision: 1,
    run: {
      ...{ id: 'run-2', workflow: 'plan', definitionDigest: hash },
      ...{ startedAt: '2031-04-05T06:00:00.000Z', endedAt: at },
    },
    ...{ replaces: [], reshaped: false, size: 'normal' },
    settings: resolved,
    rounds: nodes.map((node, index) => ({ ...stampOf(node), id: `S${String(index + 1)}` })),
    reviews: waived ? [] : [{ digest, verdict, by: actor, at }],
    ...{ points: [], confidence: 100 },
    calibration: { brier: { score: null, of: 0 }, recommended: { hits: 0, of: 0 } },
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
  const judged = judgePlanForm2(JSON.parse(JSON.stringify({ ...common, ...outcome })));
  if ('problem' in judged) throw new Error(`the fixture is no plan record: ${judged.problem}`);
  return judged.document;
}
