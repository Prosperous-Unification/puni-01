import { describe, expect, test } from 'bun:test';
import {
  type PuniPlanDraftProblemCode,
  judgeWork,
  type PuniPlanDraftWork,
} from '@puni-monorepo/shared-plan';
import {
  type PuniForm1DraftFixture,
  draft,
  leaf,
  parent,
  type PuniForm1WorkItemFixture as Item,
} from './plan.test-host';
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
/** The work of `reply` as `judgeWork` takes it: a type or priority that is none is left out. */
const workOf = ({ workItems, ...rest }: PuniForm1DraftFixture): PuniPlanDraftWork => ({
  ...rest,
  workItems: workItems.map(({ type, priority, ...entry }) => ({
    ...entry,
    ...(type === undefined || type === null ? {} : { type }),
    ...(priority === undefined || priority === null ? {} : { priority }),
  })),
});
/** The codes of what is wrong with the work of `reply`, whose leaves may be two days. */
const codesOf = (reply: PuniForm1DraftFixture) =>
  judgeWork(workOf(reply), 2).map(({ code }) => code);

describe('the work of a plan is refused as', () => {
  test.each<[PuniPlanDraftProblemCode, PuniForm1DraftFixture]>([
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
  ])('%s', (code, reply) => {
    expect(codesOf(reply)).toEqual([code]);
  });

  test('everything that is wrong with it, at once', () => {
    const bad = leaf('010', { evidence: [], dependsOn: ['020'], name: ' ', traces: [] });
    expect(codesOf({ ...of(bad), steps: [] })).toEqual([
      'leaf-without-evidence',
      'estimate-of-unknown-step',
      'unknown-dependency',
      'blank-name',
    ]);
  });
});

test('a cycle is told by the leaves that are in it', () => {
  const work = of(
    parent('010'),
    leaf('010.1', { dependsOn: ['020'] }),
    leaf('010.2'),
    parent('020'),
    leaf('020.1', { dependsOn: ['010'] }),
    leaf('030', { dependsOn: ['020'] }),
  );
  expect(judgeWork(workOf(work), 2).map(({ reason }) => reason)).toEqual([
    'these leaves wait for one another: 010.1, 020.1',
  ]);
});

describe('the work of a plan is taken when', () => {
  test.each<[string, PuniForm1DraftFixture]>([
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
  ])('%s', (_, reply) => {
    expect(codesOf(reply)).toEqual([]);
  });
});
