import { describe, expect, test } from 'bun:test';
import type { PlanDraftReply } from '@puni-monorepo/shared-plan';
import type { PlanDocument } from '@puni-monorepo/shared-records';
import { draft, drafted, hash, leaf, parent, planRef, Run, settings } from './plan.test-host';

type Item = PlanDraftReply['workItems'][number];
const of = (...workItems: readonly Item[]) => draft({ workItems: [...workItems] });
const base = draft();
const estimate = { step: 'build', optimistic: 0.5, realistic: 1, pessimistic: 1.5 };
const estimating = (...estimates: readonly Item['estimates'][number][]) =>
  of(leaf('010', { estimates: [...estimates] }));
const weights = (optimistic: number, realistic: number, pessimistic: number) =>
  draft({
    estimating: { ...base.estimating, pertWeights: { optimistic, realistic, pessimistic } },
  });
/** A draft with a step and an estimate of the one leaf for each of `days`, optimistic to pessimistic. */
const rounded = (
  rounding: 'exact' | 'floor' | 'round' | 'ceil',
  ...days: readonly (readonly [number, number, number])[]
) => {
  const given = days.map(([optimistic, realistic, pessimistic], index) => ({
    ...{ step: `build-${String(index)}`, optimistic, realistic, pessimistic },
  }));
  return draft({
    steps: given.map(({ step }) => ({ code: step, title: step })),
    estimating: { ...base.estimating, rounding },
    workItems: [leaf('010', { estimates: given })],
  });
};
const steps = (...given: readonly (readonly [string, string])[]) =>
  draft({
    steps: given.map(([code, title]) => ({ code, title })),
    workItems: [
      leaf('010', {
        estimates: [...new Set(given.map(([code]) => code))].map((step) => ({
          ...estimate,
          step,
          optimistic: 0,
          realistic: 0,
          pessimistic: 0,
        })),
      }),
    ],
  });
const tracing = (
  kind: 'goal' | 'requirement' | 'constraint' | 'question' | 'decision',
  id?: string,
) =>
  of(
    leaf('010', {
      traces: [
        { kind: 'requirement', id: 'R1' },
        { kind, ...(id === undefined ? {} : { id }) },
      ],
    }),
  );
const asking = (...blocks: readonly string[]) =>
  draft({ openQuestions: [{ question: 'Which?', decider: 'owner', blocks: [...blocks] }] });

describe('a draft is refused as', () => {
  test.each<[string, object]>([
    ['schema', { ...base, extra: 1 }],
    ['schema', of(leaf('010', { delivery: 'email' as never }))],
    ['record-value', draft({ record: { ...base.record, topics: 'Two Words' } })],
    ['malformed-number', of(leaf('010'), leaf('a'))],
    ['malformed-number', of(leaf('010'), leaf('020.'))],
    ['repeated-number', of(leaf('010'), leaf('010'))],
    ['repeated-number', of(leaf('010'), leaf('0010'))],
    ['missing-parent', of(leaf('010'), leaf('020.1'))],
    ['out-of-tree-order', of(leaf('020'), leaf('010'))],
    ['out-of-tree-order', of(parent('010'), leaf('020'), leaf('010.1'))],
    ['out-of-tree-order', of(parent('010'), leaf('010.10'), leaf('010.9'))],
    ['out-of-tree-order', of(leaf('010.1'), parent('010'))],
    ['leaf-without-evidence', of(leaf('010', { evidence: [] }))],
    ['leaf-without-evidence', of(leaf('010', { evidence: [' '] }))],
    ['missing-estimate', estimating()],
    ['missing-estimate', draft({ steps: [], workItems: [leaf('010', { estimates: [] })] })],
    ['repeated-estimate', estimating(estimate, { ...estimate, optimistic: 0 })],
    [
      'estimate-of-unknown-step',
      estimating(estimate, { step: 'ship', optimistic: 0, realistic: 0, pessimistic: 0 }),
    ],
    ['negative-estimate', estimating({ ...estimate, optimistic: -1 })],
    ['estimate-order', estimating({ ...estimate, optimistic: 1.2 })],
    ['estimate-order', estimating({ ...estimate, realistic: 1.6 })],
    ['leaf-too-big', estimating({ step: 'build', optimistic: 2, realistic: 2, pessimistic: 2.1 })],
    [
      'leaf-too-big',
      draft({
        estimating: { ...base.estimating, method: 'pessimistic' },
        workItems: [leaf('010', { estimates: [{ ...estimate, pessimistic: 2.1 }] })],
      }),
    ],
    [
      'leaf-too-big',
      draft({
        steps: [...base.steps, { code: 'ship', title: 'Ship' }],
        workItems: [
          leaf('010', {
            estimates: [
              { ...estimate, pessimistic: 2 },
              { ...estimate, step: 'ship' },
            ],
          }),
        ],
      }),
    ],
    ['leaf-too-big', rounded('ceil', [0.4, 0.4, 0.4], [0.4, 0.4, 0.4], [0.4, 0.4, 0.4])],
    ['leaf-too-big', rounded('round', [1.5, 1.5, 1.5], [0.5, 0.5, 0.5])],
    [
      'estimate-too-big',
      draft({
        estimating: { ...base.estimating, method: 'realistic' },
        workItems: [leaf('010', { estimates: [{ ...estimate, pessimistic: 44_739_243 }] })],
      }),
    ],
    ['parent-estimate', of(parent('010', { estimates: [estimate] }), leaf('010.1'))],
    ['unknown-dependency', of(leaf('010', { dependsOn: ['020'] }))],
    ['repeated-dependency', of(leaf('010'), leaf('020', { dependsOn: ['010', '010'] }))],
    ['related-dependency', of(leaf('010', { dependsOn: ['010'] }))],
    ['related-dependency', of(parent('010', { dependsOn: ['010.1'] }), leaf('010.1'))],
    ['related-dependency', of(parent('010'), leaf('010.1', { dependsOn: ['010'] }))],
    [
      'dependency-cycle',
      of(leaf('010', { dependsOn: ['020'] }), leaf('020', { dependsOn: ['010'] })),
    ],
    [
      'dependency-cycle',
      of(
        parent('010'),
        leaf('010.1', { dependsOn: ['020'] }),
        leaf('010.2'),
        parent('020'),
        leaf('020.1', { dependsOn: ['010'] }),
      ),
    ],
    [
      'dependency-cycle',
      of(
        parent('010', { dependsOn: ['020.1'] }),
        leaf('010.1'),
        parent('020', { dependsOn: ['010.1'] }),
        leaf('020.1'),
      ),
    ],
    ['step-code', steps(['Build', 'Build'])],
    ['step-code', steps(['s1', 'Build'])],
    ['repeated-step-code', steps(['build', 'Build'], ['build', 'Ship'])],
    ['repeated-step-title', steps(['build', 'Build'], ['ship', ' Build '])],
    ['blank-name', of(leaf('010', { name: ' ' }))],
    ['blank-name', of(leaf('010', { type: ' ' }))],
    ['blank-name', steps(['build', ' '])],
    ['token-count', estimating({ ...estimate, tokens: -1 })],
    ['token-count', estimating({ ...estimate, tokens: 1.5 })],
    ['priority', of(leaf('010', { priority: 0 }))],
    ['priority', of(leaf('010', { priority: 1.5 }))],
    ['pert-weights', weights(0, 0, 0)],
    ['pert-weights', weights(-1, 4, 1)],
    ['uncovered-requirement', of(leaf('010', { traces: [{ kind: 'requirement', id: 'R2' }] }))],
    [
      'uncovered-requirement',
      of(
        parent('010', { traces: [{ kind: 'requirement', id: 'R1' }] }),
        leaf('010.1', { traces: [{ kind: 'goal' }] }),
      ),
    ],
    ['untraced-leaf', of(leaf('010'), leaf('020', { traces: [] }))],
    ['unresolved-reference', tracing('requirement', 'R9')],
    ['unresolved-reference', tracing('decision', 'R1')],
    ['unresolved-reference', tracing('constraint')],
    ['unresolved-reference', tracing('question', 'Q9')],
    ['unresolved-reference', tracing('goal', 'R1')],
    ['question-blocks-nothing', asking()],
    ['question-blocks-unknown', asking('020')],
  ])('%s', (code, reply) => {
    expect(new Run().refuse({ draft: reply })).toEqual([code]);
  });

  test('everything that is wrong with it, at once', () => {
    const bad = leaf('010', { evidence: [], dependsOn: ['020'], name: ' ', traces: [] });
    const reply = { ...of(bad), record: { ...base.record, title: ' ' }, steps: [] };
    expect(new Run().refuse({ draft: reply })).toEqual([
      'record-value',
      'leaf-without-evidence',
      'estimate-of-unknown-step',
      'unknown-dependency',
      'blank-name',
      'uncovered-requirement',
      'untraced-leaf',
    ]);
  });
});

test('a cycle is told by the leaves that are in it', () => {
  const answer = new Run().take({
    draft: of(
      parent('010'),
      leaf('010.1', { dependsOn: ['020'] }),
      leaf('010.2'),
      parent('020'),
      leaf('020.1', { dependsOn: ['010'] }),
      leaf('030', { dependsOn: ['020'] }),
    ),
  });
  expect(answer).toMatchObject({
    problems: [{ reason: 'these leaves wait for one another: 010.1, 020.1' }],
  });
});

describe('a draft is taken when', () => {
  test.each<[string, object]>([
    [
      'its numbers are in order as numbers are',
      of(parent('010'), leaf('010.9'), leaf('010.10'), leaf('100'), leaf('0200')),
    ],
    [
      'a leaf is exactly as big as it may be',
      estimating({ ...estimate, realistic: 2, optimistic: 1, pessimistic: 3 }),
    ],
    [
      'its steps are no bigger once rounded down',
      rounded('floor', [1.9, 1.9, 1.9], [1.9, 1.9, 1.9]),
    ],
    [
      'what a weighted mean leaves behind is not rounded up',
      rounded('ceil', [0.4, 1.1, 1.2], [0.4, 1.1, 1.2]),
    ],
    [
      'items under one parent depend on one another',
      of(parent('010'), leaf('010.1'), leaf('010.2', { dependsOn: ['010.1'] })),
    ],
    [
      'two parents depend on one another through separate leaves in one direction',
      of(
        parent('010'),
        leaf('010.1'),
        leaf('010.2', { dependsOn: ['020.1'] }),
        parent('020'),
        leaf('020.1', { dependsOn: ['010.1'] }),
      ),
    ],
    ['titles differ in case', steps(['build', 'Build'], ['ship', 'build'])],
    ['a point counts for nothing', weights(0, 1, 0)],
    ['it traces the goal', tracing('goal')],
    ['it traces a decision', tracing('decision', 'D1')],
    ['it traces a constraint', tracing('constraint', 'C1')],
    ['it traces a question', tracing('question', 'Q1')],
    ['an open question blocks an item', asking('010')],
  ])('%s', (_, reply) => {
    expect(new Run().send({ draft: reply })).toBe('review');
  });

  test('its record values are trimmed, as they are filed', () => {
    const run = new Run();
    run.send({ draft: draft({ record: { ...base.record, title: ' A title ' } }) });
    expect(run.document.plan?.record.title).toBe('A title');
  });
});

describe('the dispositions', () => {
  type Disposition = PlanDraftReply['dispositions'][number];
  const held = drafted();
  held.review('accept');
  const before: PlanDocument = held.document;
  const [structured, legacy] = [planRef('a'), planRef('b')];
  const say = (ref: typeof legacy, workItem?: string, over: Partial<Disposition> = {}) => ({
    from: { ref, ...(workItem === undefined ? {} : { workItem }) },
    outcome: 'became' as const,
    items: ['010'],
    reason: 'So.',
    ...over,
  });
  const whole = [say(structured, '010'), say(legacy)];
  const run = () => new Run(settings, [{ ref: structured, document: before }, { ref: legacy }]);

  test('cover every item of a plan with data, and one without as a whole', () => {
    const taken = run();
    expect(taken.send({ draft: draft({ dispositions: whole }) })).toBe('review');
    expect(taken.document.unchecked).toEqual([legacy]);
  });

  test.each<[string, readonly Disposition[]]>([
    ['missing-disposition', [say(legacy)]],
    ['missing-disposition', [say(legacy), say(structured)]],
    ['missing-disposition', [say(structured, '010'), say(legacy, '7')]],
    ['repeated-disposition', [...whole, say(structured, '010')]],
    ['repeated-disposition', [...whole, say(legacy)]],
    ['unknown-predecessor', [...whole, say(planRef('c'))]],
    ['unknown-predecessor', [...whole, say({ ...legacy, digest: 'b'.repeat(64) })]],
    ['unknown-predecessor-item', [...whole, say(structured, '020')]],
    ['disposition-items', [say(structured, '010', { items: ['020'] }), say(legacy)]],
    ['disposition-items', [say(structured, '010', { items: [] }), say(legacy)]],
    ['disposition-items', [say(structured, '010', { outcome: 'done' }), say(legacy)]],
    ['form', [...whole, say(legacy, 'seven')]],
  ])('are refused as %s', (code, dispositions) => {
    expect(run().refuse({ draft: draft({ dispositions: [...dispositions] }) })).toEqual([code]);
  });

  test('a plan that replaces none has none', () => {
    const reply = draft({ dispositions: [say({ path: legacy.path, digest: hash })] });
    expect(new Run().refuse({ draft: reply })).toEqual(['unknown-predecessor']);
  });
});
