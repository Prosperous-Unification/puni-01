import { expect, test } from 'bun:test';
import type { PlanForm2 } from '@puni-monorepo/shared-records';
import { acceptedForm2Digest, judgeForm2Acceptance } from './acceptance';

type Accepted = Extract<PlanForm2, { readonly outcome: 'accepted' }>;
const owner = { kind: 'person', id: 'owner' } as const;
const at = '2031-04-07T00:00:00Z';
const hash = 'a'.repeat(64);

const work: Accepted['plan'] = {
  record: { title: 'Ship it', topics: 'ship', summary: 'Ship it.' },
  goal: 'Ship it.',
  steps: [],
  dispositions: [],
  estimating: {
    method: 'pert',
    rounding: 'exact',
    depReach: 'whole-item',
    pertWeights: { optimistic: 1, realistic: 4, pessimistic: 1 },
  },
  workItems: [],
  scope: { includes: ['It.'], leavesOut: [] },
  design: {
    overview: 'It ships.',
    requirements: [],
    components: [],
    interfaces: [],
    risks: [],
    leftOut: [],
  },
  mayMerge: false,
};

/** A plan its owner accepted as it is: its acceptance, last review and last stamp name its digest. */
function accepted(): Accepted {
  const bound = { replaces: [], reshaped: false, size: 'normal' } as const;
  const digest = acceptedForm2Digest({ plan: work, points: [], ...bound });
  return {
    schema: 'puni.plan/2',
    revision: 1,
    run: { id: 'r', startedAt: at, endedAt: at },
    ...bound,
    settings: {},
    rounds: [
      {
        ...{ id: 'S1', node: 'review', startedAt: at, endedAt: at, actor: owner, host: 'h' },
        ...{ puni: '1', head: 'abcdef0', tree: 'b'.repeat(64) },
        made: { kind: 'handedOut' },
        refusals: [],
      },
    ],
    reviews: [{ digest, verdict: 'accept', by: owner, at }],
    points: [],
    confidence: 1,
    calibration: { brier: { score: null, of: 0 }, recommended: { hits: 0, of: 0 } },
    outcome: 'accepted',
    acceptance: { kind: 'owner', digest, by: owner },
    plan: work,
  };
}

test('a plan its owner accepted as it is is accepted', () => {
  expect(judgeForm2Acceptance(accepted())).toBeUndefined();
});

test.each<[string, Partial<Accepted>]>([
  ['replaces another plan', { replaces: [{ path: 'nav/plans/2031-04-01-a.md', digest: hash }] }],
  ['is reshaped, which lets parts be missing', { reshaped: true }],
  ['is of another size', { size: 'small' }],
])('a plan that %s after its owner accepted it is not accepted', (_what, changed) => {
  expect(judgeForm2Acceptance({ ...accepted(), ...changed })).toStartWith('its owner accepted ');
});
