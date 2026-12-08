import { expect, test } from 'bun:test';
import { judgeForm2 } from '@puni-monorepo/shared-plan';
import { calibratePoints } from '@puni-monorepo/shared-points';
import {
  type PuniPlanForm2,
  readRecordData,
  recordDataSchemas,
} from '@puni-monorepo/shared-records';
import { renderPlanForm2 } from './plan-form-2-body';

type Point = PuniPlanForm2['points'][number];

const at = '2031-04-05T06:07:08.000Z';
const hash = 'a'.repeat(64);
const old = { path: 'nav/plans/2031-04-01-old.md', digest: hash };
const options = [
  { id: 'a', text: 'Clay.', consequences: 'Slow.', effect: 'none', reversible: true },
  { id: 'b', text: 'Steel.', consequences: 'Fast.', effect: 'none', reversible: true },
] as const;
/** A point its owner resolved as it recommended. */
const pot: Point = {
  ...{ id: 'f-1', kind: 'decision', title: 'Which pot?', criteria: [], evidence: [], options },
  impact: 6,
  forecast: [
    { option: 'a', chance: 0.8 },
    { option: 'b', chance: 0.2 },
  ],
  ...{ recommended: 'a', confidence: 0.8 },
  resolution: { outcome: 'chosen', option: 'a', effect: 'none', reason: 'So.', by: 'owner' },
  status: 'decided',
};
/** A point its owner resolved against what it recommended. */
const cup: Point = {
  ...{ ...pot, id: 'f-2', title: 'Which cup?', impact: 3 },
  forecast: [
    { option: 'a', chance: 0.6 },
    { option: 'b', chance: 0.4 },
  ],
  ...{ recommended: 'a', confidence: 0.6 },
  resolution: { outcome: 'chosen', option: 'b', effect: 'none', reason: 'So.', by: 'owner' },
};
const points = [pot, cup];
const ended = {
  schema: 'puni.plan/6',
  revision: 0,
  run: { id: 'run-1', workflow: 'plan', definitionDigest: hash, startedAt: at, endedAt: at },
  replaces: [old],
  reshaped: false,
  size: 'normal',
  settings: {},
  rounds: [],
  reviews: [],
  points,
  confidence: 1,
  calibration: calibratePoints(points),
} as const;
const document: PuniPlanForm2 = {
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
        traces: [
          { kind: 'requirement', id: 'R1' },
          { kind: 'component', id: 'C1' },
        ],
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

/** `held`, which must be a valid plan of form 2. */
function valid(held: PuniPlanForm2): PuniPlanForm2 {
  if (held.plan === undefined) throw new Error('the fixture holds no plan');
  expect(judgeForm2({ ...held, plan: held.plan }, Infinity)).toEqual([]);
  return held;
}

test('[p20] the body says everything, under its sections in their order', () => {
  const text = renderPlanForm2(valid(document));
  expect([...text.matchAll(/^## (.+)$/gmu)].map(([, name]) => name)).toEqual([
    ...['Goal', 'Scope', 'Points', 'Design', 'Tasks', 'What came of what it replaces'],
  ]);
  for (const said of [
    '- Tea. ## Not a heading\n',
    'Confidence of the plan: 1.00. Recommendations the owner took: 1 of 2. Mean error of the forecasts: 0.40.',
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

test('[p30] the body names no replaced plan where there is none, and says how a plan without a draft ended', () => {
  expect(renderPlanForm2(valid({ ...document, replaces: [] }))).not.toContain('What came of');
  expect(renderPlanForm2({ ...ended, outcome: 'abandoned', reason: 'No tea.' })).toContain(
    'The plan ended `abandoned`: No tea.',
  );
});

test('[p30] the body shows how each point was scored over time, and what would reopen it', () => {
  const rescored: Point = {
    ...pot,
    history: [
      {
        impact: 4,
        forecast: [
          { option: 'a', chance: 0.3 },
          { option: 'b', chance: 0.7 },
        ],
      },
    ],
    reopenedBy: 'The shop sells no clay pots.',
  };
  const text = renderPlanForm2(valid({ ...document, points: [rescored, cup] }));
  expect(text).toContain('- Scored before: impact 4; a 0.30, b 0.70\n');
  expect(text).toContain('- Reopened by: The shop sells no clay pots.');
});

test('[p30] the body shows the decision graph, whose titles cannot break its fence or the data block', () => {
  const titled: Point = { ...pot, title: 'Which "pot"? ``` <b>|x|\n```json puni-data' };
  const resting: Point = {
    ...cup,
    relations: [
      { kind: 'assumes', to: 'f-1', option: 'a', why: 'A clay pot.' },
      { kind: 'informs', to: 'f-1', why: 'Cups follow pots.' },
    ],
  };
  const related: PuniPlanForm2 = {
    ...document,
    points: [titled, resting],
    plan: {
      ...document.plan,
      design: {
        ...document.plan.design,
        requirements: [{ id: 'R1', text: 'Hot.', scenarios: ['It steams'], points: ['f-1'] }],
      },
    },
  };
  const text = renderPlanForm2(valid(related));
  expect([...text.matchAll(/^## (.+)$/gmu)].map(([, name]) => name)).toEqual([
    ...['Goal', 'Scope', 'Points', 'Design', 'Decision graph', 'Tasks'],
    'What came of what it replaces',
  ]);
  const graph = text.slice(
    text.indexOf('```mermaid'),
    text.indexOf('```\n', text.indexOf('```mermaid') + 3),
  );
  expect(graph).toContain(
    '  p_f_1["f-1: Which #quot;pot#quot;? #96;#96;#96; #lt;b#gt;#124;x#124; #96;#96;#96;json puni-data"]',
  );
  expect(graph).toContain('  p_f_2 -->|assumes a| p_f_1\n  p_f_2 -->|informs| p_f_1');
  expect(text).toContain('- f-1: points f-2 (assumes), f-2 (informs); design R1; leaves none\n');
  const record = `${text}\n\`\`\`json puni-data\n${JSON.stringify(related)}\n\`\`\`\n`;
  expect(readRecordData('plan', record, recordDataSchemas)).toMatchObject({ kind: 'document' });
});

test('[p30] the body has no decision graph where no point relates to another', () => {
  expect(renderPlanForm2(valid(document))).not.toContain('## Decision graph');
});
