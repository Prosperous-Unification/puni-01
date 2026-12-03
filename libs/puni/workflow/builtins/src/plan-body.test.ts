import { describe, expect, test } from 'bun:test';
import {
  judgePlanDocument,
  type PlanDocument,
  type PlanDraft,
} from '@puni-monorepo/shared-records';
import { renderPlan, renderPlanDraft } from './plan-body';

const at = '2031-04-05T06:07:08.000Z';
const hash = 'a'.repeat(64);
const by = { kind: 'person', id: 'owner' } as const;
const legacy = { path: 'nav/plans/2031-04-01-legacy.md', digest: hash };
const held = { path: 'nav/plans/2031-04-01-held.md', digest: hash };

const draft: PlanDraft = {
  record: { title: 'The title', topics: 'a-topic', summary: 'The summary.' },
  goal: 'The goal.\n```\n# Not a heading',
  steps: [{ code: 'build', title: 'Build it' }],
  estimating: {
    method: 'realistic',
    pertWeights: { optimistic: 2, realistic: 5, pessimistic: 3 },
    rounding: 'ceil',
    depReach: 'anchor-slice',
  },
  workItems: [
    {
      ...{ number: '010', name: 'The parent', type: 'epic', notes: 'The notes.', traces: [] },
      ...{ evidence: [], delivery: 'operation', estimates: [], dependsOn: [], priority: 4 },
    },
    {
      ...{ number: '010.1', name: 'The leaf', type: null, notes: '', delivery: 'record' },
      traces: [{ kind: 'requirement', id: 'R7' }, { kind: 'goal' }],
      evidence: ['one proof', 'another'],
      estimates: [{ step: 'build', optimistic: 0.5, realistic: 1, pessimistic: 1.5, tokens: 900 }],
      ...{ dependsOn: ['020'], priority: null },
    },
  ],
  dispositions: [
    { from: { ref: held, workItem: '030' }, outcome: 'became', items: ['010'], reason: 'So.' },
    { from: { ref: legacy }, outcome: 'done', items: [], reason: 'It was.' },
  ],
  openQuestions: [{ question: 'Which?', decider: 'the owner', blocks: ['010.1'] }],
};
const common = {
  schema: 'puni.plan/1',
  stress: 'off',
  ...{ revision: 1, run: { id: 'run-1', startedAt: at, endedAt: at } },
  derivedFrom: { path: 'nav/intents/2031-04-02-a.md', digest: hash },
  ...{ replaces: [legacy, held], unchecked: [legacy], settings: {}, rounds: [] },
  reviews: [{ digest: hash, verdict: 'revise', notes: 'Say more.', by, at }],
} as const;
const accepted: PlanDocument = {
  ...{ ...common, outcome: 'accepted', plan: draft },
  acceptance: { kind: 'owner', digest: hash, by },
};

test('the plan rendered here is one a record can hold', () => {
  expect(judgePlanDocument(accepted)).toHaveProperty('document');
});

test('a draft as text says everything in it, since its owner accepts what they read', () => {
  const text = renderPlanDraft(draft);
  expect(text).toStartWith('# The title\n\nThe summary. Topics: a-topic.\n');
  for (const said of [
    '- The goal. ``` # Not a heading\n',
    '- build: Build it\n',
    '- Method realistic, weights 2/5/3, rounding ceil, dependencies on the anchor-slice.\n',
    '- 010 (epic, operation, priority 4): The parent The notes.\n',
    '- 010.1 (record): The leaf (R7, goal) Needs: 020. Days: build 0.5/1/1.5 and 900 tokens. Evidence: one proof; another.\n',
    `- 030 of ${held.path}: became 010. So.\n`,
    `- ${legacy.path}: done. It was.\n`,
    '- Which? Decided by: the owner. Blocks: 010.1.\n',
  ]) {
    expect(text).toContain(said);
  }
});

describe('the body of a record', () => {
  test('says how it ended, the draft, what was not checked, the points and the reviews', () => {
    const text = renderPlan(accepted);
    expect(text).toStartWith(
      '# The title\n\nThe plan ended `accepted`.\n\nIts owner accepted it.\n\n## Goal\n',
    );
    expect(text).toContain('- 010.1 (record): The leaf');
    expect(text).toContain(`items nobody checked\n\n- ${legacy.path}\n`);
    expect(text).toContain('## Stress test\n\nOff.\n');
    expect(text).toContain(`- ${at}: revise: Say more.\n`);
    expect(renderPlan({ ...accepted, stress: { points: [] } })).toContain('\n\nNo points.\n');
  });

  test('gives the reason of one that was abandoned, even without a draft', () => {
    const text = renderPlan({ ...common, outcome: 'abandoned', reason: 'Too late.' });
    expect(text).toContain('\n\nThe plan ended `abandoned`: Too late.\n');
    expect(text).not.toContain('## Work');
  });
});
