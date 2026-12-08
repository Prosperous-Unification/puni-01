import { throws } from 'node:assert/strict';
import { expect, test } from 'bun:test';
import type { PuniPlanForm2 } from '@puni-monorepo/shared-records';
import { reachOf } from './decision-reach';

type Accepted = Extract<PuniPlanForm2, { readonly outcome: 'accepted' }>;
type Leaf = Accepted['plan']['workItems'][number];

const option = (id: string) => ({
  id,
  text: id,
  consequences: 'So.',
  effect: 'change' as const,
  reversible: true,
});
const point = (id: string, over: object = {}): Accepted['points'][number] => ({
  id,
  kind: 'decision',
  title: id,
  criteria: [],
  evidence: [],
  options: [option('a'), option('b')],
  resolution: { outcome: 'chosen', option: 'a', effect: 'change', reason: 'So.', by: 'owner' },
  status: 'decided',
  ...over,
});
/** A leaf `number` of `days` realistic days, tracing `traces`. */
const leaf = (number: string, days: number, traces: Leaf['traces']): Leaf => ({
  number,
  name: number,
  type: null,
  notes: '',
  evidence: ['Seen.'],
  delivery: 'pr',
  priority: null,
  dependsOn: [],
  traces,
  estimates: [{ step: 'build', optimistic: days, realistic: days, pessimistic: days }],
  touches: ['a.ts'],
  tests: { none: 'None.' },
  docs: { none: 'None.' },
});

const plan: Accepted['plan'] = {
  record: { title: 'Tea', topics: 'tea', summary: 'Tea.' },
  goal: 'Tea.',
  steps: [{ code: 'build', title: 'Build' }],
  dispositions: [],
  estimating: {
    method: 'pert',
    rounding: 'exact',
    depReach: 'whole-item',
    pertWeights: { optimistic: 1, realistic: 4, pessimistic: 1 },
  },
  scope: { includes: ['Tea.'], leavesOut: [] },
  design: {
    overview: 'Tea.',
    requirements: [{ id: 'R1', text: 'Hot.', scenarios: ['Steams.'], points: ['f-2'] }],
    components: [{ id: 'C1', purpose: 'Pot.', paths: ['pot.ts'], points: ['f-3'] }],
    interfaces: [],
    risks: [],
    leftOut: [],
  },
  workItems: [
    leaf('010', 1, [{ kind: 'point', id: 'f-1' }]),
    leaf('020', 2, [
      { kind: 'requirement', id: 'R1' },
      { kind: 'point', id: 'f-2' },
    ]),
    leaf('030', 0.5, [{ kind: 'component', id: 'C1' }]),
    leaf('040', 3, [{ kind: 'goal' }]),
  ],
  finalReview: { id: 'code-quality', version: '1' },
  mayMerge: false,
};

const points = [
  point('f-1'),
  point('f-2', { relations: [{ kind: 'assumes', to: 'f-1', option: 'a', why: 'So.' }] }),
  point('f-3', { relations: [{ kind: 'informs', to: 'f-1', why: 'So.' }] }),
];

test('[p20] a changed decision reaches what rests on it through points and design, each leaf once', () => {
  const reach = reachOf(plan, points, 'f-1', 'b');
  expect(reach).toEqual({
    point: 'f-1',
    option: 'b',
    points: [
      { id: 'f-2', effect: 'reopen', from: 'f-1', kind: 'assumes' },
      { id: 'f-3', effect: 'review', from: 'f-1', kind: 'informs' },
    ],
    design: ['R1'],
    leaves: ['010', '020'],
    days: 3,
  });
});

test('[p20] keeping a decision reaches only the leaves that trace it', () => {
  expect(reachOf(plan, points, 'f-1', 'a')).toMatchObject({
    points: [],
    design: [],
    leaves: ['010'],
    days: 1,
  });
});

test('[p30] a point the plan does not hold is named', () => {
  throws(() => reachOf(plan, points, 'f-9'), /the plan holds no point f-9/);
});
