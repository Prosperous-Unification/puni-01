import { throws } from 'node:assert/strict';
import { describe, expect, test } from 'bun:test';
import {
  calibratePoints,
  planConfidence,
  type PuniWorkflowPoint,
} from '@puni-monorepo/shared-points';
import { judgeBuildable, judgeForm2, judgeForm2Acceptance } from '@puni-monorepo/shared-plan';
import {
  judgePlanDraft,
  judgePlanForm2,
  notInSource,
  type PuniPlanForm2,
} from '@puni-monorepo/shared-records';
import { days, design, document, leaf, plan, point, read, reaccepted } from './form-2.test-host';
import { wbsPlanOf } from './wbs-plan';

/**
 * The code of every problem `judgeForm2` finds in `value`, which its owner accepted as it is: an
 * input carries no defect but the ones its test declares, so its acceptance holds, or gives
 * exactly `refusal` where that follows from its declared defect.
 */
const codes = (value: unknown, refusal?: string): readonly string[] => {
  const held = read(value);
  expect(judgeForm2Acceptance(held)).toBe(refusal);
  return judgeForm2(held, Infinity).map(({ code }) => code);
};
const replaced = { path: 'nav/plans/2031-04-01-a.md', digest: 'a'.repeat(64) };
/** What the plan says became of the plan it replaces. */
const dispositions = [{ from: { ref: replaced }, outcome: 'done', items: [], reason: 'Built.' }];
/** {@link document} with its leaf changed by `over` and its top by `top`, accepted as it now is. */
const withLeaf = (over: object, top: object = {}) =>
  reaccepted({
    ...document,
    ...top,
    plan: { ...plan, dispositions, workItems: [{ ...leaf, ...over }] },
  });
/** {@link document} with its design changed by `over`, accepted as it now is. */
const withDesign = (over: object) =>
  reaccepted({ ...document, plan: { ...plan, design: { ...design, ...over } } });

/** {@link document} with `points`, the confidence and calibration they make, accepted as it now is. */
const withPoints = (points: readonly object[]) =>
  reaccepted({
    ...document,
    points,
    confidence: planConfidence(points as readonly PuniWorkflowPoint[]),
    calibration: calibratePoints(points as readonly PuniWorkflowPoint[]),
  });

type Semantic = Parameters<typeof judgeForm2>[0];
/** The fields `judgeForm2` reads, its plan optional, as a plan the schema refuses may hold them. */
type Parsed = Omit<Semantic, 'plan'> & { readonly plan?: Semantic['plan'] };
/** `value` as JSON holds it, which keeps no undefined field. */
const reparse = (value: object): Parsed => JSON.parse(JSON.stringify(value)) as Parsed;
/** `value` as JSON holds it, read as the accepted branch of a plan of form 2. */
const reparseAccepted = (value: object) =>
  JSON.parse(JSON.stringify(value)) as Extract<PuniPlanForm2, { readonly outcome: 'accepted' }>;

/** A plan the schema refuses for the one field it breaks. */
interface Malformed {
  readonly what: string;
  readonly value: object;
  /** The whole diagnostic of the schema. */
  readonly problem: string;
  /** The code of every problem `judgeForm2` finds in its plan. */
  readonly codes: readonly string[];
}
/** A {@link Malformed} plan, which keeps its acceptance or has it removed. */
type Refused =
  (Malformed & { readonly acceptance: 'kept' }) | (Malformed & { readonly acceptance: 'removed' });

/** What makes a plan reshaped from the plan it replaces. */
const reshapedFrom = { reshaped: true, replaces: [replaced] };
const source = { ...reshapedFrom, plan: { ...document.plan, dispositions } };

describe('a plan of form 2', () => {
  test('that says everything has nothing wrong', () => {
    expect(codes(document)).toEqual([]);
    expect(judgeBuildable(read(document))).toEqual([]);
  });

  test.each<Refused>([
    {
      what: 'a field it does not know',
      value: { ...document, more: 1 },
      problem: 'more must be removed',
      codes: [],
      acceptance: 'kept',
    },
    {
      what: 'a confidence above 1',
      value: { ...document, confidence: 1.1 },
      problem: 'confidence must be at most 1',
      codes: ['plan-derived'],
      acceptance: 'kept',
    },
    {
      what: 'an estimate with a confidence above 1',
      value: withLeaf({ estimates: [{ step: 'build', ...days, confidence: 2 }] }),
      problem: 'plan.workItems[0].estimates[0].confidence must be at most 1',
      codes: [],
      acceptance: 'kept',
    },
    {
      what: 'an accepted plan without its acceptance',
      value: { ...document, acceptance: undefined },
      problem: 'acceptance must be an object (was missing)',
      codes: [],
      acceptance: 'removed',
    },
  ])('is refused for $what', (row) => {
    const parsed = reparse(row.value);
    expect(judgePlanForm2(parsed)).toEqual({ problem: row.problem });
    const { plan: held } = parsed;
    expect(held).toBeDefined();
    if (held === undefined) return;
    const found: readonly string[] = judgeForm2({ ...parsed, plan: held }, Infinity).map(
      ({ code }) => code,
    );
    expect(found).toEqual(row.codes);
    if (row.acceptance === 'kept') {
      expect(judgeForm2Acceptance(reparseAccepted(row.value))).toBeUndefined();
    }
  });

  test.each<[string, unknown, readonly string[]]>([
    [
      'a point has one option',
      withPoints([
        { ...point, options: point.options.slice(0, 1), forecast: point.forecast.slice(0, 1) },
      ]),
      ['point-without-options'],
    ],
    [
      'a point has no impact',
      withPoints([{ ...point, impact: undefined }]),
      ['point-without-score'],
    ],
    [
      'a point has no chance for an option',
      withPoints([{ ...point, forecast: point.forecast.slice(0, 1) }]),
      ['point-without-score'],
    ],
    [
      'a point has a chance for what is no option',
      withPoints([{ ...point, forecast: [...point.forecast, { option: 'c', chance: 0.1 }] }]),
      ['point-without-score'],
    ],
    [
      'a point has a chance for an option twice',
      withPoints([
        {
          ...point,
          forecast: [point.forecast[0], { option: 'a', chance: 0.2 }],
        },
      ]),
      ['point-without-score'],
    ],
    [
      'a point assumes what is not there',
      withPoints([{ ...point, assumes: [{ point: 'f-2', option: 'a' }] }]),
      ['unknown-point'],
    ],
    [
      'a requirement rests on a point that is not there',
      withDesign({
        requirements: [{ id: 'R1', text: 'Hot.', scenarios: ['Poured.'], points: ['f-9'] }],
      }),
      ['unknown-point'],
    ],
    [
      'a point relates to what is not there',
      withPoints([{ ...point, relations: [{ kind: 'informs', to: 'f-2', why: 'So.' }] }]),
      ['point-relation'],
    ],
    [
      'a point assumes another without naming its option',
      withPoints([
        point,
        { ...point, id: 'f-2', relations: [{ kind: 'assumes', to: 'f-1', why: 'So.' }] },
      ]),
      ['point-relation'],
    ],
    [
      'a point conflicts with an option the other does not offer',
      withPoints([
        point,
        {
          ...point,
          id: 'f-2',
          relations: [{ kind: 'conflicts', to: 'f-1', option: 'a', toOption: 'z', why: 'So.' }],
        },
      ]),
      ['point-relation'],
    ],
    [
      'a requirement has no scenario',
      withDesign({ requirements: [{ id: 'R1', text: 'Hot.', scenarios: [] }] }),
      ['requirement-without-scenario'],
    ],
    [
      'a requirement has no leaf',
      withLeaf({ traces: [{ kind: 'component', id: 'C1' }] }),
      ['requirement-without-leaf'],
    ],
    [
      'a component has no leaf',
      withLeaf({ traces: [{ kind: 'requirement', id: 'R1' }] }),
      ['component-without-leaf'],
    ],
    ['an id is repeated', withPoints([point, point]), ['repeated-id']],
    [
      'a leaf traces what is not there',
      withLeaf({ traces: [...leaf.traces, { kind: 'point', id: 'f-9' }] }),
      ['unresolved-trace'],
    ],
    ['a leaf touches nothing', withLeaf({ touches: [] }), ['leaf-without-touches']],
    ['a leaf has no tests', withLeaf({ tests: undefined }), ['leaf-without-tests']],
    ['a leaf names no test', withLeaf({ tests: [] }), ['leaf-without-tests']],
    [
      'a leaf has blank reasons for no tests',
      withLeaf({ tests: { none: ' ' } }),
      ['leaf-without-tests'],
    ],
    ['a leaf has no docs', withLeaf({ docs: undefined }), ['leaf-without-docs']],
    [
      'a leaf has blank reasons for no docs',
      withLeaf({ docs: { none: ' ' } }),
      ['leaf-without-docs'],
    ],
    ['a record names no result', withLeaf({ delivery: 'record' }), ['leaf-without-result']],
    ['the work is wrong as in form 1', withLeaf({ evidence: [] }), ['leaf-without-evidence']],
    [
      'no final review is named',
      reaccepted({ ...document, plan: { ...plan, finalReview: undefined } }),
      ['plan-without-review-template'],
    ],
    [
      'the chances of a point add to more than 1',
      withPoints([{ ...point, forecast: [point.forecast[0], { option: 'b', chance: 0.9 }] }]),
      ['point-forecast'],
    ],
    [
      'a point recommends what its chances do not',
      withPoints([{ ...point, recommended: 'b' }]),
      ['point-forecast'],
    ],
    [
      'a point has a confidence its chances do not make',
      withPoints([{ ...point, confidence: 0.9 }]),
      ['point-forecast'],
    ],
    [
      'a point chose an option it does not offer',
      withPoints([{ ...point, resolution: { ...point.resolution, option: 'z' } }]),
      ['point-choice'],
    ],
    ['the plan has a made-up confidence', { ...document, confidence: 0.5 }, ['plan-derived']],
    [
      'the plan has a made-up calibration',
      {
        ...document,
        calibration: { ...document.calibration, recommended: { hits: 0, of: 1 } },
      },
      ['plan-derived'],
    ],
    [
      'a leaf names a blank test',
      withLeaf({ tests: [{ name: ' ', proves: ' ' }] }),
      ['leaf-without-tests'],
    ],
    ['a leaf names a blank home', withLeaf({ docs: [' '] }), ['leaf-without-docs']],
    [
      'a requirement has a blank scenario',
      withDesign({ requirements: [{ id: 'R1', text: 'Hot.', scenarios: [' '] }] }),
      ['requirement-without-scenario'],
    ],
  ])('has a problem where %s', (_what, value, expected) => {
    expect(codes(value)).toEqual(expected);
  });

  test.each<[string, unknown, readonly string[]]>([
    [
      'a point is open',
      withPoints([{ ...point, resolution: undefined }]),
      ['point-without-resolution'],
    ],
    [
      'a point chose an option with another effect',
      withPoints([{ ...point, resolution: { ...point.resolution, effect: 'change' } }]),
      ['point-choice'],
    ],
  ])(
    'has a problem where %s, so its point is not settled for its acceptance',
    (_what, value, expected) => {
      expect(codes(value, 'these points are not resolved and done: f-1')).toEqual(expected);
    },
  );

  test('takes a point that recommends nothing where an option ties with another answer', () => {
    const forecast = [
      { option: 'a', chance: 2 / 5 },
      { option: 'b', chance: 1 / 5 },
    ];
    const tied = { ...point, forecast, recommended: undefined, confidence: undefined };
    const value = reaccepted({
      ...document,
      points: [tied],
      calibration: calibratePoints([tied as PuniWorkflowPoint]),
    });
    expect(codes(value)).toEqual([]);
  });

  test('takes points that relate to each other by every kind', () => {
    const related = [
      point,
      {
        ...point,
        id: 'f-2',
        relations: [
          { kind: 'assumes', to: 'f-1', option: 'a', why: 'Tea is brewed.' },
          { kind: 'refines', to: 'f-1', why: 'Which tea.' },
          { kind: 'conflicts', to: 'f-1', option: 'b', toOption: 'a', why: 'Not both.' },
          { kind: 'informs', to: 'f-1', why: 'Evidence.' },
          { kind: 'precedes', to: 'f-1', why: 'Asked first.' },
        ],
      },
    ];
    expect(codes(withPoints(related))).toEqual([]);
  });

  test('holds relations only from data version 3', () => {
    const related = withPoints([
      point,
      { ...point, id: 'f-2', relations: [{ kind: 'informs', to: 'f-1', why: 'So.' }] },
    ]);
    throws(() => read({ ...related, schema: 'puni.plan/2' }), /relations must be removed/);
    expect(read({ ...withPoints([point]), schema: 'puni.plan/2' }).schema).toBe('puni.plan/2');
  });

  test('takes a design whose parts rest on points it holds', () => {
    const rested = withDesign({
      requirements: [
        { id: 'R1', text: 'Hot.', scenarios: ['Poured, it steams.'], points: ['f-1'] },
      ],
    });
    expect(codes(rested)).toEqual([]);
  });

  test('is accepted again once a relation of a point changes', () => {
    const held = read(withPoints([point, { ...point, id: 'f-2' }]));
    const related = {
      ...held,
      points: [
        held.points[0],
        { ...held.points[1], relations: [{ kind: 'informs', to: 'f-1', why: 'So.' }] },
      ],
    };
    expect(judgeForm2Acceptance(related as typeof held)).toMatch(/accepted/);
  });

  test('takes a leaf that says why it has no tests or documentation', () => {
    expect(
      codes(withLeaf({ tests: { none: 'Words only.' }, docs: { none: 'No home changes.' } })),
    ).toEqual([]);
  });

  test('that is reshaped takes a point its source did not score', () => {
    const bare = { ...point, options: [], impact: undefined, forecast: undefined };
    const unjudged = { brier: { score: null, of: 0 }, recommended: { hits: 0, of: 0 } };
    const reshaped = reaccepted({ ...document, ...source, points: [bare], calibration: unjudged });
    expect(codes(reshaped)).toEqual([]);
    expect(judgeBuildable(read(reshaped))).toEqual([]);
    const unreshaped = read(reaccepted({ ...reshaped, reshaped: false }));
    expect(judgeForm2Acceptance(unreshaped)).toBeUndefined();
    expect(judgeBuildable(unreshaped).map(({ code }) => code)).toEqual([
      'point-without-options',
      'point-without-score',
      'point-forecast',
      'point-choice',
    ]);
  });

  test('that is reshaped replaces a plan, or it may not lack what its source lacked', () => {
    const value = withLeaf({ touches: [] }, { reshaped: true, replaces: [] });
    expect(codes(value)).toEqual(['reshaped-without-source']);
  });

  test('says what became of each plan it replaces', () => {
    const replaced = 'nav/plans/2031-04-02-b.md';
    const replaces = [...source.replaces, { path: replaced, digest: 'b'.repeat(64) }];
    const held = read(reaccepted({ ...document, ...source, replaces }));
    expect(judgeForm2Acceptance(held)).toBeUndefined();
    expect(judgeForm2(held, Infinity)).toEqual([
      {
        code: 'replaced-without-disposition',
        reason: `nothing says what became of the work of ${replaced}, which the plan replaces`,
      },
    ]);
  });

  test('that is reshaped is not built with an operation whose result its source lacked', () => {
    const lacking = Object.fromEntries([['result', notInSource]]);
    const value = withLeaf({ delivery: 'operation', ...lacking }, reshapedFrom);
    expect(codes(value)).toEqual([]);
    expect(judgeBuildable(read(value))).toEqual([
      { code: 'leaf-without-result', reason: '1 still lacks the result its source did not name' },
    ]);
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

test('a plan keeps points its run decided for its owner only from data version 4', () => {
  const delegated = withPoints([{ ...point, resolution: { ...point.resolution, by: 'delegate' } }]);
  throws(() => read({ ...delegated, schema: 'puni.plan/3' }), /resolution.by must be/);
  expect(read({ ...delegated, schema: 'puni.plan/4' }).schema).toBe('puni.plan/4');
});

describe('a plan from data version 5', () => {
  const linked = (over: object) => ({
    ...withPoints([{ ...point, status: 'decided', addedIn: 'S1', ...over }]),
    schema: 'puni.plan/5',
  });

  test('keeps each point with the status its fields make, and the rounds it names', () => {
    const held = linked({ resolution: { ...point.resolution, round: 'S1' } });
    expect(codes(reaccepted(held))).toEqual([]);
  });

  test('is refused a status its point does not have', () => {
    expect(codes(reaccepted(linked({ status: 'verified' })))).toEqual(['point-status']);
  });

  test('is refused a round its rounds do not hold', () => {
    const named = linked({ addedIn: 'S9', resolution: { ...point.resolution, round: 'S8' } });
    expect(judgeForm2(read(reaccepted(named)), Infinity).map(({ reason }) => reason)).toEqual([
      'the point f-1 was added in the round S9, which the plan does not hold',
      'the point f-1 was resolved in the round S8, which the plan does not hold',
    ]);
  });

  test('must keep a status on each point', () => {
    throws(
      () => read(reaccepted({ ...withPoints([point]), schema: 'puni.plan/5' })),
      /status must be/u,
    );
  });
});
