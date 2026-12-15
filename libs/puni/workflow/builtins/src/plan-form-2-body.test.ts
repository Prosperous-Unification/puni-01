import { describe, expect, test } from 'bun:test';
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
  impact: 60,
  forecast: [
    { option: 'a', chance: 80 },
    { option: 'b', chance: 20 },
  ],
  ...{ recommended: 'a', confidence: 80 },
  resolution: { outcome: 'chosen', option: 'a', effect: 'none', reason: 'So.', by: 'owner' },
  status: 'decided',
};
/** A point its owner resolved against what it recommended. */
const cup: Point = {
  ...{ ...pot, id: 'f-2', title: 'Which cup?', impact: 30 },
  forecast: [
    { option: 'a', chance: 60 },
    { option: 'b', chance: 40 },
  ],
  ...{ recommended: 'a', confidence: 60 },
  resolution: { outcome: 'chosen', option: 'b', effect: 'none', reason: 'So.', by: 'owner' },
};
const points = [pot, cup];
const ended = {
  schema: 'puni.plan/7',
  revision: 0,
  run: { id: 'run-1', workflow: 'plan', definitionDigest: hash, startedAt: at, endedAt: at },
  replaces: [old],
  reshaped: false,
  size: 'normal',
  settings: {},
  rounds: [],
  reviews: [],
  points,
  confidence: 100,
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
        estimates: [{ step: 'build', optimistic: 1, realistic: 2, pessimistic: 3, confidence: 80 }],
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
    'Confidence of the plan: 100%. Recommendations the owner took: 1 of 2. Mean error of the forecasts: 0.40.',
    '- R1: Hot. Scenarios: It steams.\n',
    '- C1: Brews. Paths: src/tea.ts.\n',
    '- brew()\n',
    '- Spills.\n',
    '- Cups.\n',
    'Confidence: build 80%. Touches: src/tea.ts. Tests: tea.test.ts proves it is hot. Docs: none, no home changes.',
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
        impact: 40,
        forecast: [
          { option: 'a', chance: 30 },
          { option: 'b', chance: 70 },
        ],
      },
    ],
    reopenedBy: 'The shop sells no clay pots.',
  };
  const text = renderPlanForm2(valid({ ...document, points: [rescored, cup] }));
  expect(text).toContain('- Scored before: impact 40%; a 30%, b 70%\n');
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

describe('[p20] a plan made together', () => {
  test("the body of a plan made together shows what was agreed, the mockup's version or the summary, and what to try", () => {
    type Together = Extract<
      PuniPlanForm2,
      { readonly schema: 'puni.plan/8'; readonly outcome: 'accepted' }
    >;
    const approval = { by: { kind: 'person', id: 'owner' }, at, digest: 'f'.repeat(64) } as const;
    const told = {
      understanding: 'Green tea,\nbrewed hot.',
      assumed: ['One pot at a time.'],
      learned: ['The last pot was too strong.'],
      approval,
    };
    const mockup = {
      canvas: { artifact: 'tea-kitchen', version: '3', kit: 'abcdef0' },
      files: [{ name: 'Kitchen.dc.html', digest: 'e'.repeat(64) }],
    };
    const tries = [
      { after: '1', shows: ['Kitchen'], look: 'The pot steams.', commands: ['puni tea brew'] },
    ];
    const together = (agreed: NonNullable<Together['agreed']>): Together => ({
      ...document,
      schema: 'puni.plan/8',
      plan: { ...document.plan, tries, mayMerge: true },
      agreed,
    });

    const shown = renderPlanForm2(valid(together({ ...told, mockup })));
    expect([...shown.matchAll(/^## (.+)$/gmu)].map(([, name]) => name)).toEqual([
      ...['Goal', 'Scope', 'What was agreed', 'Points', 'Design', 'Tasks'],
      ...['What can be tried', 'What came of what it replaces'],
    ]);
    for (const said of [
      '## What was agreed\n\nGreen tea, brewed hot.\n',
      '### Assumed\n\n- One pot at a time.\n',
      '### Learned\n\n- The last pot was too strong.\n',
      `- By person owner at ${at}, digest ${'f'.repeat(64)}.\n`,
      '- The mockup on the canvas tea-kitchen at version 3, kit abcdef0.\n',
      `- File Kitchen.dc.html: ${'e'.repeat(64)}.\n`,
      '### f-1 Which pot?',
      '- Its build may merge.\n',
      '## What can be tried\n\n- After 1: The pot steams. Shows: Kitchen. Commands: puni tea brew.\n',
    ]) {
      expect(shown).toContain(said);
    }
    const pretend = { files: mockup.files };
    expect(renderPlanForm2(valid(together({ ...told, mockup: pretend })))).toContain(
      '- The mockup, a pretend session on no canvas.\n',
    );
    const kitless = { ...mockup, canvas: { artifact: 'tea-kitchen', version: '4' } };
    expect(renderPlanForm2(valid(together({ ...told, mockup: kitless })))).toContain(
      'on the canvas tea-kitchen at version 4, holding no kit.\n',
    );
    const summed = renderPlanForm2(valid(together({ ...told, summary: 'Green tea,\nhot.' })));
    expect(summed).toContain('- The summary: Green tea, hot.\n');
    expect(summed).not.toContain('The mockup');
    const migrated: Together = { ...document, schema: 'puni.plan/8' };
    expect(renderPlanForm2(valid(migrated))).toBe(renderPlanForm2(valid(document)));
  });
});
