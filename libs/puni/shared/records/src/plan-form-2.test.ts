import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type } from 'arktype';
import {
  draftOfReply,
  judgePlanForm2,
  planForm2DraftSchema,
  planForm2DraftReplySchema,
} from './plan-form-2';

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

describe('[p10] a plan made together', () => {
  test('puni.plan/8 reads what was agreed, over a mockup or a summary, and what can be tried, refuses one without an approval, and puni.plan/7 refuses both', () => {
    interface Sample {
      readonly agreed: { readonly mockup: object; readonly approval: object };
      readonly plan: { readonly tries: unknown };
    }
    const filed = JSON.parse(
      readFileSync(join(import.meta.dir, 'filed-data', 'plan-8.json'), 'utf8'),
    ) as Sample;
    /** `value` without its `key`. */
    const without = (value: object, key: string) =>
      Object.fromEntries(Object.entries(value).filter(([name]) => name !== key));
    const { agreed, ...unagreed } = filed;
    const { mockup, ...told } = agreed;
    const unapproved = without(agreed, 'approval');
    const untried = without(filed.plan, 'tries');
    const summarised = { ...told, summary: 'A pot of green tea, one at a time.' };
    const kitless = { ...mockup, canvas: { artifact: 'tea-kitchen', version: '3' } };
    const pretend = {
      digest: 'f'.repeat(64),
      files: [{ name: 'sessions/brew.txt', digest: 'e'.repeat(64) }],
    };
    const problemOf = (value: object) => {
      const judged = judgePlanForm2(value);
      return 'problem' in judged ? judged.problem : undefined;
    };

    for (const read of [
      filed,
      { ...filed, agreed: summarised },
      { ...filed, agreed: { ...agreed, mockup: kitless } },
      { ...filed, agreed: { ...agreed, mockup: pretend } },
    ]) {
      expect<object>(judgePlanForm2(read)).toEqual({ document: read });
    }
    expect(problemOf({ ...filed, agreed: { ...summarised, mockup } })).toBe(
      'agreed.summary must be removed or agreed.mockup must be removed',
    );
    expect(problemOf({ ...filed, agreed: told })).toBe(
      'agreed.mockup must be an object or agreed.summary must be a string',
    );
    expect(problemOf({ ...filed, agreed: unapproved })).toBe('agreed.approval must be an object');
    expect(problemOf(unagreed)).toBe('agreed must be an object (was missing)');
    expect(problemOf({ ...filed, plan: untried })).toBe(
      'plan.tries must be an array (was missing)',
    );
    expect(problemOf({ ...filed, plan: { ...filed.plan, extra: 1 } })).toBe(
      'plan.extra must be removed',
    );
    // A plan of puni.plan/7 holds undeclared keys of its work, as filed: its digest is frozen.
    expect(problemOf({ ...filed, schema: 'puni.plan/7' })).toBe('agreed must be removed');
    expect(problemOf({ ...filed, schema: 'puni.plan/7', plan: untried })).toBe(
      'agreed must be removed',
    );
  });
});
