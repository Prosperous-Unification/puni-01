import { expect, test } from 'bun:test';
import type { PlanForm2 } from '@puni-monorepo/shared-records';
import { renderPlanForm2 } from './plan-form-2-body';

const at = '2031-04-05T06:07:08.000Z';
const hash = 'a'.repeat(64);
const old = { path: 'nav/plans/2031-04-01-old.md', digest: hash };
const ended = {
  schema: 'puni.plan/2',
  revision: 0,
  run: { id: 'run-1', startedAt: at, endedAt: at },
  replaces: [old],
  reshaped: false,
  size: 'normal',
  settings: {},
  rounds: [],
  reviews: [],
  points: [],
  confidence: 0.75,
  calibration: { brier: { score: 0.25, of: 2 }, recommended: { hits: 1, of: 2 } },
} as const;
const document: PlanForm2 = {
  ...ended,
  outcome: 'accepted',
  acceptance: { kind: 'owner', digest: hash, by: { kind: 'person', id: 'owner' } },
  plan: {
    record: { title: 'Tea', topics: 'tea', summary: 'Tea.' },
    goal: 'Tea.\n## Not a heading',
    scope: { includes: ['Green.'], leavesOut: ['Black.'] },
    design: {
      overview: 'A pot.',
      requirements: [{ id: 'R1', text: 'Hot.', scenarios: ['It steams'] }],
      components: [{ id: 'C1', purpose: 'Brews.', paths: ['src/tea.ts'] }],
      interfaces: ['brew()'],
      risks: ['Spills.'],
      leftOut: ['Cups.'],
    },
    steps: [{ code: 'build', title: 'Build it' }],
    estimating: {
      method: 'pert',
      pertWeights: { optimistic: 1, realistic: 4, pessimistic: 1 },
      rounding: 'exact',
      depReach: 'whole-item',
    },
    workItems: [
      {
        ...{ number: '1', name: 'Brew', type: null, notes: '', evidence: ['It is hot'] },
        ...{ delivery: 'pr', dependsOn: [], priority: null },
        traces: [{ kind: 'requirement', id: 'R1' }],
        estimates: [
          { step: 'build', optimistic: 1, realistic: 2, pessimistic: 3, confidence: 0.8 },
        ],
        touches: ['src/tea.ts'],
        tests: [{ name: 'tea.test.ts', proves: 'it is hot' }],
        docs: { none: 'no home changes' },
      },
    ],
    dispositions: [{ from: { ref: old }, outcome: 'became', items: ['1'], reason: 'So.' }],
    finalReview: { id: 'general', version: '1' },
    mayMerge: false,
  },
};

test('the body says everything, under its sections in their order', () => {
  const text = renderPlanForm2(document);
  expect([...text.matchAll(/^## (.+)$/gmu)].map(([, name]) => name)).toEqual([
    ...['Goal', 'Scope', 'Points', 'Design', 'Tasks', 'What came of what it replaces'],
  ]);
  for (const said of [
    '- Tea. ## Not a heading\n',
    'Confidence of the plan: 0.75. Recommendations the owner took: 1 of 2. Mean error of the forecasts: 0.25.',
    '- R1: Hot. Scenarios: It steams.\n',
    '- C1: Brews. Paths: src/tea.ts.\n',
    '- brew()\n',
    '- Spills.\n',
    '- Cups.\n',
    'Confidence: build 0.80. Touches: src/tea.ts. Tests: tea.test.ts proves it is hot. Docs: none, no home changes.',
    '- Final review: general at version 1.\n- Its owner merges.\n',
    `- ${old.path}: became 1. So.\n`,
  ]) {
    expect(text).toContain(said);
  }
});

test('the body names no replaced plan where there is none, and says how a plan without a draft ended', () => {
  expect(renderPlanForm2({ ...document, replaces: [] })).not.toContain('What came of');
  expect(renderPlanForm2({ ...ended, outcome: 'abandoned', reason: 'No tea.' })).toContain(
    'The plan ended `abandoned`: No tea.',
  );
});
