import { createPlanRunServices } from './plan-services.feature';
import { throws } from 'node:assert/strict';
import { describe, expect, test } from 'bun:test';
import {
  calibratePoints,
  planConfidence,
  type PuniWorkflowPoint,
} from '@puni-monorepo/shared-points';
import { judgeBuildable, judgeForm2, judgeForm2Acceptance } from '@puni-monorepo/shared-plan';
import {
  draftOfReply,
  judgePlanForm2,
  notInSource,
  planForm2DraftReplySchema,
  type PuniPlanForm2Draft,
  type PuniPlanForm2,
} from '@puni-monorepo/shared-records';
import { days, design, document, leaf, plan, point, read, reaccepted } from './form-2.test-host';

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

describe('[p20] a plan of form 2', () => {
  test('that says everything has nothing wrong', () => {
    expect(codes(document)).toEqual([]);
    expect(judgeBuildable(read(document))).toEqual([]);
  });

  test('keeps a resolved question whose only forecast weight was another answer', () => {
    const held = withPoints([
      {
        ...point,
        kind: 'question',
        options: [],
        forecast: [],
        other: 100,
        recommended: undefined,
        confidence: undefined,
        rationale: 'No answer was known.',
        resolution: {
          outcome: 'other',
          text: 'The owner answered.',
          effect: 'none',
          reason: 'So.',
          by: 'owner',
        },
      },
    ]);
    expect(codes(held)).toEqual([]);
    expect(judgeForm2(read(held), Infinity, 'legacy').map(({ code }) => code)).toEqual([
      'point-without-options',
    ]);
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
      what: 'a confidence above 100',
      value: { ...document, confidence: 101 },
      problem: 'confidence must be at most 100',
      codes: ['plan-derived'],
      acceptance: 'kept',
    },
    {
      what: 'an estimate with a confidence above 100',
      value: withLeaf({ estimates: [{ step: 'build', ...days, confidence: 200 }] }),
      problem: 'plan.workItems[0].estimates[0].confidence must be at most 100',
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
      withPoints([{ ...point, forecast: [...point.forecast, { option: 'c', chance: 10 }] }]),
      ['point-without-score'],
    ],
    [
      'a point has a chance for an option twice',
      withPoints([
        {
          ...point,
          forecast: [point.forecast[0], { option: 'a', chance: 20 }],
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
    ['the work is wrong', withLeaf({ evidence: [] }), ['leaf-without-evidence']],
    [
      'no final review is named',
      reaccepted({ ...document, plan: { ...plan, finalReview: undefined } }),
      ['plan-without-review-template'],
    ],
    [
      'the chances of a point add to more than 100',
      withPoints([{ ...point, forecast: [point.forecast[0], { option: 'b', chance: 90 }] }]),
      ['point-forecast'],
    ],
    [
      'a point recommends what its chances do not',
      withPoints([{ ...point, recommended: 'b' }]),
      ['point-forecast'],
    ],
    [
      'a point has a confidence its chances do not make',
      withPoints([{ ...point, confidence: 90 }]),
      ['point-forecast'],
    ],
    [
      'a point chose an option it does not offer',
      withPoints([{ ...point, resolution: { ...point.resolution, option: 'z' } }]),
      ['point-choice'],
    ],
    ['the plan has a made-up confidence', { ...document, confidence: 50 }, ['plan-derived']],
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
      withPoints([{ ...point, resolution: undefined, status: 'open' }]),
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
      { option: 'a', chance: 40 },
      { option: 'b', chance: 20 },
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

test('[p30] a plan keeps points its run decided for its owner', () => {
  const delegated = withPoints([{ ...point, resolution: { ...point.resolution, by: 'delegate' } }]);
  expect(read(delegated).points[0]?.resolution?.by).toBe('delegate');
});

describe('[p20] a plan', () => {
  const linked = (over: object) => withPoints([{ ...point, addedIn: 'S1', ...over }]);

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
      () => read(reaccepted(withPoints([{ ...point, status: undefined }]))),
      /status must be/u,
    );
  });
});

test('[p20] verification rejects malformed plans and accepts executable case and file selectors', async () => {
  const held = read(document);
  const verify = async (over: Partial<PuniPlanForm2Draft['workItems'][number]>) => {
    const { output } = await createPlanRunServices()['navigator plan judge'].run({
      input: {
        plan: {
          ...held.plan,
          workItems: held.plan.workItems.map((planned) => ({ ...planned, ...over })),
        },
        points: held.points,
        maxDays: Infinity,
      },
      env: {
        actor: { kind: 'worker', id: 'judge' },
        workspace: { root: '.' },
        host: { id: 'test', platform: 'test', labels: {} },
        secrets: {},
      },
    });
    return output.problems.map(({ reason }) => reason);
  };
  const file = 'future/deep/new.test.tsx';
  const title = 'values > zero [first]';
  const proof = { name: file, proves: 'the value is positive' };
  for (const name of [
    'a.test.ts>title',
    'a.test.ts >title',
    ' > title',
    'a.test.ts >   ',
    '/a.test.ts',
    'a/../../a.test.ts',
    'x/*.test.ts',
    'src/tea.ts',
  ]) {
    expect((await verify({ tests: [{ ...proof, name }] }))[0]).toContain('1 tests[0].name');
  }
  for (const fields of [
    { expect: 'was zero' },
    { expectedCase: title },
    { expect: '   ', expectedCase: title },
    { name: `${file} > ${title}`, expect: 'zero', expectedCase: title },
  ]) {
    expect((await verify({ tests: [{ ...proof, ...fields }] }))[0]).toMatch(
      /1 tests\[0\].*expect/iu,
    );
  }
  expect((await verify({ touches: ['../escape'], docs: { none: 'no home' } }))[0]).toContain(
    '1 touches[0]',
  );
  expect((await verify({ touches: ['future'], docs: ['future-other/new.ts#pour'] }))[0]).toContain(
    '1 docs[0]',
  );
  expect(
    await verify({
      touches: ['future'],
      docs: ['future/new.ts#pour'],
      tests: [
        proof,
        { ...proof, name: `${file} > ${title}`, expect: 'was zero' },
        { ...proof, expectedCase: title, expect: 'was zero' },
      ],
    }),
  ).toEqual([]);
  const declared = { ...proof, expectedCase: title, expect: 'was zero' };
  const workWithProof = (declaration: typeof declared) => {
    const drafted = draftOfReply(
      planForm2DraftReplySchema.assert({
        ...plan,
        workItems: [{ ...leaf, tests: { list: [declaration] }, docs: { list: leaf.docs } }],
      }),
    );
    if ('problem' in drafted) throw new Error(drafted.problem);
    return read(reaccepted({ ...document, plan: drafted.draft }));
  };
  const filed = workWithProof(declared);
  expect(judgeForm2Acceptance(filed)).toBeUndefined();
  const changedProof = workWithProof({ ...declared, expect: 'overflow' });
  expect(judgeForm2Acceptance({ ...changedProof, acceptance: filed.acceptance })).toMatch(
    /accepted/u,
  );
  expect(
    judgeForm2(read(withLeaf({ tests: [{ ...proof, name: 'expect> {}' }] })), Infinity),
  ).toMatchObject([{ code: 'leaf-declaration' }]);
  const historical = read(withLeaf({ tests: [{ ...proof, name: 'the original prose title' }] }));
  expect(judgeForm2(historical, Infinity)).toEqual([]);
  expect(judgeBuildable(historical)).toMatchObject([{ code: 'leaf-declaration' }]);
});
