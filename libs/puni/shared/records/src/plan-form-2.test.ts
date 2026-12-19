import { expect, test } from 'bun:test';
import { type } from 'arktype';
import { draftOfReply, planForm2DraftSchema, planForm2DraftReplySchema } from './plan-form-2';

const leaf = (said: object) => ({
  number: '010',
  name: 'Brew',
  type: null,
  notes: '',
  evidence: ['Tea.'],
  delivery: 'pr',
  dependsOn: [],
  priority: null,
  traces: [{ kind: 'goal' }],
  estimates: [{ step: 'build', optimistic: 0.1, realistic: 0.2, pessimistic: 0.3 }],
  touches: ['src/tea.ts'],
  ...said,
});
const reply = (said: object) =>
  planForm2DraftReplySchema.assert({
    record: { title: 'Tea', topics: 'tea', summary: 'Tea.' },
    goal: 'Tea.',
    scope: { includes: ['Tea.'], leavesOut: [] },
    design: {
      overview: 'A pot.',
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
    workItems: [leaf(said)],
    dispositions: [],
    finalReview: { id: 'code-quality', version: '1' },
    mayMerge: false,
  });
const leafOf = (taken: ReturnType<typeof draftOfReply>) =>
  'draft' in taken ? taken.draft.workItems[0] : taken;

test('[p20] a drafted leaf gives its tests and docs as lists, or none with why, as a plan of form 2 holds them', () => {
  const listed = draftOfReply(
    reply({ tests: { list: [{ name: 'tea.test.ts', proves: 'hot' }] }, docs: { list: ['a.md'] } }),
  );
  expect(leafOf(listed)).toMatchObject({
    tests: [{ name: 'tea.test.ts', proves: 'hot' }],
    docs: ['a.md'],
  });
  const none = draftOfReply(
    reply({ tests: { list: [], none: 'no code' }, docs: { list: [], none: 'no home' } }),
  );
  expect(leafOf(none)).toMatchObject({ tests: { none: 'no code' }, docs: { none: 'no home' } });
  expect('draft' in none && planForm2DraftSchema(none.draft) instanceof type.errors).toBe(false);
});

test('[p20] a drafted leaf that gives a list and says why it has none is refused', () => {
  expect(draftOfReply(reply({ docs: { list: ['a.md'], none: 'no home' } }))).toEqual({
    problem: 'the leaf 010 gives docs and says why it has none',
  });
});

test('[p20] the draft keeps the diagnostic and the exact case of a whole-file proof', () => {
  const tests = [
    { name: 'tea.test.ts', proves: 'tea brews', expectedCase: 'brews', expect: 'cold' },
  ];
  const stored = draftOfReply(reply({ tests: { list: tests } }));
  expect(leafOf(stored)).toMatchObject({
    tests: [
      {
        name: 'expect> {"name":"tea.test.ts","expect":"cold","expectedCase":"brews"}',
        proves: 'tea brews',
      },
    ],
  });
  expect('draft' in stored && planForm2DraftSchema.allows(stored.draft)).toBe(true);
});
