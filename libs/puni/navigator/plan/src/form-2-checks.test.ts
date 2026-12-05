import { describe, expect, test } from 'bun:test';
import { calibratePoints, type Point } from '@puni-monorepo/shared-points';
import { judgeBuildable, judgeForm2 } from '@puni-monorepo/shared-plan';
import { judgePlanDraft, judgePlanForm2, notInSource } from '@puni-monorepo/shared-records';
import { days, design, document, leaf, plan, point, read } from './form-2.test-host';
import { wbsPlanOf } from './wbs-plan';

const codes = (value: unknown): readonly string[] =>
  judgeForm2(read(value), Infinity).map(({ code }) => code);
const replaced = { path: 'nav/plans/2031-04-01-a.md', digest: 'a'.repeat(64) };
/** What the plan says became of the plan it replaces. */
const dispositions = [{ from: { ref: replaced }, outcome: 'done', items: [], reason: 'Built.' }];
const withLeaf = (over: object, top: object = {}) => ({
  ...document,
  ...top,
  plan: { ...plan, dispositions, workItems: [{ ...leaf, ...over }] },
});
const withDesign = (over: object) => ({
  ...document,
  plan: { ...plan, design: { ...design, ...over } },
});

/** What makes a plan reshaped from the plan it replaces. */
const reshapedFrom = { reshaped: true, replaces: [replaced] };
const source = { ...reshapedFrom, plan: { ...document.plan, dispositions } };

describe('a plan of form 2', () => {
  test('that says everything has nothing wrong', () => {
    expect(codes(document)).toEqual([]);
    expect(judgeBuildable(read(document))).toEqual([]);
  });

  test.each([
    ['a field it does not know', { ...document, more: 1 }],
    ['a confidence above 1', { ...document, confidence: 1.1 }],
    [
      'an estimate with a confidence above 1',
      withLeaf({ estimates: [{ step: 'build', ...days, confidence: 2 }] }),
    ],
    ['an accepted plan without its acceptance', { ...document, acceptance: undefined }],
  ])('is refused for %s', (_what, value) => {
    expect('problem' in judgePlanForm2(JSON.parse(JSON.stringify(value)))).toBe(true);
  });

  test.each<[string, unknown, string]>([
    [
      'a point has one option',
      { ...document, points: [{ ...point, options: point.options.slice(0, 1) }] },
      'point-without-options',
    ],
    [
      'a point has no impact',
      { ...document, points: [{ ...point, impact: undefined }] },
      'point-without-score',
    ],
    [
      'a point has no chance for an option',
      { ...document, points: [{ ...point, forecast: point.forecast.slice(0, 1) }] },
      'point-without-score',
    ],
    [
      'a point has a chance for what is no option',
      {
        ...document,
        points: [{ ...point, forecast: [...point.forecast, { option: 'c', chance: 0.1 }] }],
      },
      'point-without-score',
    ],
    [
      'a point has a chance for an option twice',
      {
        ...document,
        points: [{ ...point, forecast: [point.forecast[0], point.forecast[0]] }],
      },
      'point-without-score',
    ],
    [
      'a point is open',
      { ...document, points: [{ ...point, resolution: undefined }] },
      'point-without-resolution',
    ],
    [
      'a point assumes what is not there',
      { ...document, points: [{ ...point, assumes: [{ point: 'f-2', option: 'a' }] }] },
      'unknown-point',
    ],
    [
      'a requirement has no scenario',
      withDesign({ requirements: [{ id: 'R1', text: 'Hot.', scenarios: [] }] }),
      'requirement-without-scenario',
    ],
    [
      'a requirement has no leaf',
      withLeaf({ traces: [{ kind: 'component', id: 'C1' }] }),
      'requirement-without-leaf',
    ],
    [
      'a component has no leaf',
      withLeaf({ traces: [{ kind: 'requirement', id: 'R1' }] }),
      'component-without-leaf',
    ],
    ['an id is repeated', { ...document, points: [point, point] }, 'repeated-id'],
    [
      'a leaf traces what is not there',
      withLeaf({ traces: [...leaf.traces, { kind: 'point', id: 'f-9' }] }),
      'unresolved-trace',
    ],
    ['a leaf touches nothing', withLeaf({ touches: [] }), 'leaf-without-touches'],
    ['a leaf has no tests', withLeaf({ tests: undefined }), 'leaf-without-tests'],
    ['a leaf names no test', withLeaf({ tests: [] }), 'leaf-without-tests'],
    [
      'a leaf has blank reasons for no tests',
      withLeaf({ tests: { none: ' ' } }),
      'leaf-without-tests',
    ],
    ['a leaf has no docs', withLeaf({ docs: undefined }), 'leaf-without-docs'],
    [
      'a leaf has blank reasons for no docs',
      withLeaf({ docs: { none: ' ' } }),
      'leaf-without-docs',
    ],
    ['a record names no result', withLeaf({ delivery: 'record' }), 'leaf-without-result'],
    ['the work is wrong as in form 1', withLeaf({ evidence: [] }), 'leaf-without-evidence'],
    [
      'no final review is named',
      { ...document, plan: { ...plan, finalReview: undefined } },
      'plan-without-review-template',
    ],
    [
      'the chances of a point add to more than 1',
      {
        ...document,
        points: [{ ...point, forecast: [point.forecast[0], { option: 'b', chance: 0.9 }] }],
      },
      'point-forecast',
    ],
    [
      'a point recommends what its chances do not',
      { ...document, points: [{ ...point, recommended: 'b' }] },
      'point-forecast',
    ],
    [
      'a point has a confidence its chances do not make',
      { ...document, points: [{ ...point, confidence: 0.9 }] },
      'point-forecast',
    ],
    [
      'a point chose an option it does not offer',
      {
        ...document,
        points: [{ ...point, resolution: { ...point.resolution, option: 'z' } }],
      },
      'point-choice',
    ],
    [
      'a point chose an option with another effect',
      {
        ...document,
        points: [{ ...point, resolution: { ...point.resolution, effect: 'change' } }],
      },
      'point-choice',
    ],
    ['the plan has a made-up confidence', { ...document, confidence: 0.5 }, 'plan-derived'],
    [
      'the plan has a made-up calibration',
      {
        ...document,
        calibration: { ...document.calibration, recommended: { hits: 0, of: 1 } },
      },
      'plan-derived',
    ],
    [
      'a leaf names a blank test',
      withLeaf({ tests: [{ name: ' ', proves: ' ' }] }),
      'leaf-without-tests',
    ],
    ['a leaf names a blank home', withLeaf({ docs: [' '] }), 'leaf-without-docs'],
    [
      'a requirement has a blank scenario',
      withDesign({ requirements: [{ id: 'R1', text: 'Hot.', scenarios: [' '] }] }),
      'requirement-without-scenario',
    ],
  ])('has a problem where %s', (_what, value, code) => {
    expect(codes(value)).toContain(code);
  });

  test('takes a point that recommends nothing where an option ties with another answer', () => {
    const forecast = [
      { option: 'a', chance: 2 / 5 },
      { option: 'b', chance: 1 / 5 },
    ];
    const tied = { ...point, forecast, recommended: undefined, confidence: undefined };
    const value = { ...document, points: [tied], calibration: calibratePoints([tied as Point]) };
    expect(codes(value)).toEqual([]);
  });

  test('takes a leaf that says why it has no tests or documentation', () => {
    expect(
      codes(withLeaf({ tests: { none: 'Words only.' }, docs: { none: 'No home changes.' } })),
    ).toEqual([]);
  });

  test('that is reshaped takes a point its source did not score', () => {
    const bare = { ...point, options: [], impact: undefined, forecast: undefined };
    const unjudged = { brier: { score: null, of: 0 }, recommended: { hits: 0, of: 0 } };
    const reshaped = { ...document, ...source, points: [bare], calibration: unjudged };
    expect(codes(reshaped)).toEqual([]);
    expect(judgeBuildable(read(reshaped))).toEqual([]);
    expect(judgeBuildable(read({ ...reshaped, reshaped: false }))).toHaveLength(4);
  });

  test('that is reshaped replaces a plan, or it may not lack what its source lacked', () => {
    const value = { ...withLeaf({ touches: [] }), reshaped: true, replaces: [] };
    expect(codes(value)).toContain('reshaped-without-source');
  });

  test('says what became of each plan it replaces', () => {
    const replaced = 'nav/plans/2031-04-02-b.md';
    const replaces = [...source.replaces, { path: replaced, digest: 'b'.repeat(64) }];
    expect(judgeForm2(read({ ...document, ...source, replaces }), Infinity)).toContainEqual({
      code: 'replaced-without-disposition',
      reason: `nothing says what became of the work of ${replaced}, which the plan replaces`,
    });
  });

  test('that is reshaped is not built with an operation whose result its source lacked', () => {
    const lacking = Object.fromEntries([['result', notInSource]]);
    const value = withLeaf({ delivery: 'operation', ...lacking }, reshapedFrom);
    expect(judgeBuildable(read(value)).map(({ code }) => code)).toContain('leaf-without-result');
  });

  test('that is reshaped may say its source lacks a part, but is not built so', () => {
    const lacking = { tests: { none: notInSource }, docs: { none: notInSource }, touches: [] };
    const value = withLeaf(lacking, reshapedFrom);
    expect(codes(value)).toEqual([]);
    expect(judgeBuildable(read(value)).map(({ code }) => code)).toEqual([
      'leaf-without-touches',
      'leaf-without-tests',
    ]);
  });
});

test('exports the same rows to the WBS as form 1', () => {
  const target = { budgetFactor: 1, timezone: 'UTC', exportedAt: new Date(0) };
  const { number, name, type, notes, evidence, dependsOn, priority } = leaf;
  const form1 = judgePlanDraft({
    ...{ record: plan.record, goal: plan.goal, steps: plan.steps, estimating: plan.estimating },
    workItems: [
      {
        ...{ number, name, type, notes, evidence, dependsOn, priority },
        ...{ delivery: 'pr', traces: [], estimates: [{ step: 'build', ...days }] },
      },
    ],
    ...{ dispositions: [], openQuestions: [] },
  });
  if ('problem' in form1) throw new Error(form1.problem);
  expect(wbsPlanOf(read(document).plan, target)).toEqual(wbsPlanOf(form1.draft, target));
});
