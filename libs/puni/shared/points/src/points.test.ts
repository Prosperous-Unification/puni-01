import type { PuniValueOrProblem } from '@puni-monorepo/shared-failures';
import { describe, expect, test } from 'bun:test';
import { type } from 'arktype';
import {
  applyClaims,
  claimApplied,
  decidedPoints,
  defaultSettleSettings,
  discoveryIsOver,
  findReplySchema,
  formatPoints,
  isUndone,
  judgeCandidates,
  mergedCandidates,
  mergeReplySchema,
  needsOwner,
  pointsWith,
  ownerDecisionSchema,
  type PuniWorkflowPoint,
  type PuniWorkflowPointCandidate,
  type PuniWorkflowPointKind,
  rankedPoints,
  scoredPoints,
  scoreReplySchema,
  settledPoints,
  statusOf,
  verifiedPoints,
  verifyReplySchema,
  hostPathIn,
  withStatuses,
} from './index';
import type { PuniProofTest } from './proof';

const option = (id: string, over: Partial<PuniWorkflowPointCandidate['options'][number]> = {}) => ({
  id,
  text: `Do ${id}.`,
  consequences: `Then ${id}.`,
  effect: 'change' as const,
  reversible: true,
  ...over,
});
const found = (
  title: string,
  over: Partial<PuniWorkflowPointCandidate> = {},
): PuniWorkflowPointCandidate => ({
  kind: 'bug',
  title,
  criteria: ['facts'],
  evidence: ['a.ts:1 says tea'],
  options: [option('a'), option('b', { effect: 'none' })],
  ...over,
});
const point = (over: Partial<PuniWorkflowPoint> = {}): PuniWorkflowPoint => ({
  ...found('Tea'),
  id: 'f-1',
  ...over,
});
const score = (impact: number, weights: readonly [number, number], other = 0, id = 'f-1') => ({
  point: id,
  impact,
  rationale: 'Because.',
  weights: [
    { option: 'a', weight: weights[0] },
    { option: 'b', weight: weights[1] },
  ],
  other,
});
const testOf = (title: string, expected = `Expected ${title}.`): PuniProofTest => ({
  name: `a.test.ts > ${title}`,
  files: [{ path: 'a.test.ts', content: `test('${title}')` }],
  expect: expected,
});
const unprovable = (why: string) => ({ reason: 'documentation' as const, why });
const valueOf = <Value>(judged: PuniValueOrProblem<Value>): Value => {
  if (judged.problem !== undefined) throw new Error(judged.problem);
  return judged.value;
};
const scored = (
  impact: number,
  weights: readonly [number, number],
  over: Partial<PuniWorkflowPoint> = {},
) => valueOf(scoredPoints([point(over)], [score(impact, weights)]));

describe('[p20] finding points', () => {
  test.each<[string, Partial<PuniWorkflowPointCandidate>, string]>([
    ['an unknown criterion', { criteria: ['taste'] }, 'names the unknown criterion taste'],
    ['no criterion', { criteria: [] }, 'names no criterion'],
    ['a blank title', { title: ' ' }, 'a blank title'],
    ['a repeated criterion', { criteria: ['facts', 'facts'] }, 'repeats a criterion'],
    ['blank evidence beside some', { evidence: ['a', ' '] }, 'has blank evidence'],
    ['one option', { options: [option('a')] }, 'needs 2 to 5 options'],
    ['a repeated option', { options: [option('a'), option('a')] }, 'repeats an option id'],
  ])('%s is refused', (_name, over, problem) => {
    expect(judgeCandidates([found('Tea', over)], ['facts']).problem).toContain(problem);
  });

  test.each<[PuniWorkflowPointKind, boolean]>([
    ['bug', true],
    ['improvement', true],
    ['decision', false],
    ['question', false],
  ])('a %s needs evidence: %p', (kind, needs) => {
    const { problem } = judgeCandidates([found('Tea', { kind, evidence: [] })], ['facts']);
    expect(problem !== undefined).toBe(needs);
  });

  test('a duplicate adds its evidence to what it repeats; the rest get ids', () => {
    const candidates = [
      found('Tea', { evidence: ['b'] }),
      found('Milk'),
      found('Milk again', { evidence: ['c'] }),
    ];
    const merged = valueOf(
      mergedCandidates([point()], candidates, [
        { candidate: 1, point: 'f-1' },
        { candidate: 3, earlier: 2 },
      ]),
    );
    expect(merged.map(({ id, title, evidence }) => [id, title, evidence])).toEqual([
      ['f-1', 'Tea', ['a.ts:1 says tea', 'b']],
      ['f-2', 'Milk', ['a.ts:1 says tea', 'c']],
    ]);
  });

  test.each([
    [{ candidate: 2, point: 'f-1' }, 'is not the place of one candidate'],
    [{ candidate: 1 }, 'must name exactly one of point and earlier'],
    [{ candidate: 1, point: 'f-1', earlier: 1 }, 'must name exactly one of point and earlier'],
    [{ candidate: 1, point: 'f-9' }, 'names the unknown point f-9'],
    [{ candidate: 1, earlier: 1 }, 'must name an earlier candidate'],
  ])('the duplicate %p is refused', (duplicate, problem) => {
    expect(mergedCandidates([point()], [found('Tea')], [duplicate]).problem).toContain(problem);
  });

  test('merged duplicates keep every distinct test', () => {
    const held = point({ proof: { tests: [testOf('a'), testOf('b')] } });
    const candidates = [
      found('Tea again', { proof: { tests: [testOf('b', 'Another message.'), testOf('c')] } }),
      found('Tea once more', { proof: { tests: [testOf('d')] } }),
    ];
    const [merged] = valueOf(
      mergedCandidates([held], candidates, [
        { candidate: 1, point: 'f-1' },
        { candidate: 2, point: 'f-1' },
      ]),
    );
    expect(merged?.proof).toEqual({ tests: [testOf('a'), testOf('b'), testOf('c'), testOf('d')] });
  });

  test("a merged point with a test drops its duplicates' unprovable reasons", () => {
    const tested = { tests: [testOf('a')] } as const;
    const inWiki = found('Tea', { proof: { unprovable: [unprovable('A wiki page.')] } });
    const inAnotherPage = found('Tea again', {
      proof: { unprovable: [unprovable('Another page.')] },
    });
    const merged = valueOf(
      mergedCandidates(
        [],
        [inWiki, found('Tea tested', { proof: tested }), inAnotherPage],
        [
          { candidate: 2, earlier: 1 },
          { candidate: 3, earlier: 1 },
        ],
      ),
    );
    expect(merged.map(({ id, proof }) => [id, proof])).toEqual([['f-1', tested]]);
    const [untested] = valueOf(
      mergedCandidates([], [inWiki, inAnotherPage], [{ candidate: 2, earlier: 1 }]),
    );
    expect(untested?.proof).toEqual({
      unprovable: [unprovable('A wiki page.'), unprovable('Another page.')],
    });
  });

  test('with bugSurvives a bug merged into an earlier improvement survives as a bug with its proof', () => {
    const proof = { tests: [testOf('a')] } as const;
    const candidates = [found('Tea', { kind: 'improvement' }), found('Tea is cold', { proof })];
    const duplicates = [{ candidate: 2, earlier: 1 }];
    const [survived] = valueOf(mergedCandidates([], candidates, duplicates, { bugSurvives: true }));
    expect([survived?.kind, survived?.proof]).toEqual(['bug', proof]);
    const [kept] = valueOf(mergedCandidates([], candidates, duplicates));
    expect([kept?.kind, kept?.proof]).toEqual(['improvement', proof]);
  });

  test('merged duplicates whose tests share a name but differ in files keep both tests', () => {
    const helper = { path: 'tea.ts', content: 'export const tea = 1;' };
    const [file] = testOf('a').files;
    const withHelper: PuniProofTest = { ...testOf('a'), files: [file, helper] };
    const reordered: PuniProofTest = { ...withHelper, files: [helper, file], expect: 'Later.' };
    const candidates = [
      found('Tea', { proof: { tests: [testOf('a')] } }),
      found('Tea again', { proof: { tests: [withHelper] } }),
      found('Tea once more', { proof: { tests: [reordered, testOf('a', 'Later.')] } }),
    ];
    const [merged] = valueOf(
      mergedCandidates([], candidates, [
        { candidate: 2, earlier: 1 },
        { candidate: 3, earlier: 1 },
      ]),
    );
    expect(merged?.proof).toEqual({ tests: [testOf('a'), withHelper] });
  });

  test('with bugSurvives a bug merged into an earlier question without options keeps its own options', () => {
    const first = { tests: [testOf('a')] } as const;
    const second = { tests: [testOf('b')] } as const;
    const candidates = [
      found('Tea?', { kind: 'question', options: [] }),
      found('Tea is cold', { proof: first }),
      found('Tea is too cold', { proof: second, options: [option('c'), option('d')] }),
    ];
    const [survived] = valueOf(
      mergedCandidates(
        [],
        candidates,
        [
          { candidate: 2, earlier: 1 },
          { candidate: 3, earlier: 1 },
        ],
        { bugSurvives: true },
      ),
    );
    expect(survived).toMatchObject({ id: 'f-1', title: 'Tea?', kind: 'bug' });
    expect(survived?.options).toEqual(found('Tea is cold').options);
    expect(survived?.proof).toEqual({ tests: [testOf('a'), testOf('b')] });
    expect(survived && judgeCandidates([survived], ['facts']).problem).toBeUndefined();
  });

  test('a new point takes an id past the highest held, so a dropped one is never given again', () => {
    const held = [point(), point({ id: 'f-3' })];
    expect(pointsWith(held, [found('Milk'), found('Sugar')]).map(({ id }) => id)).toEqual([
      'f-1',
      'f-3',
      'f-4',
      'f-5',
    ]);
    const merged = valueOf(mergedCandidates(held, [found('Milk')], []));
    expect(merged.map(({ id }) => id)).toEqual(['f-1', 'f-3', 'f-4']);
  });

  test('discovery ends after a later run with nothing new, or at the limit', () => {
    expect(
      [[0], [2, 1], [2, 0], [0, 0], [3, 2, 1]].map((runs) => discoveryIsOver(runs, 3)),
    ).toEqual([false, false, true, true, true]);
  });
});

describe('[p20] scoring and settling points', () => {
  test('the leading option is recommended, with its share as the confidence', () => {
    expect(scored(50, [75, 25])).toMatchObject([{ recommended: 'a', confidence: 75, impact: 50 }]);
  });

  test('a tie, and another answer leading, recommend nothing', () => {
    expect(scored(50, [50, 50])[0]?.recommended).toBeUndefined();
    const other = valueOf(scoredPoints([point()], [score(50, [25, 0], 75)]));
    expect(other[0]?.recommended).toBeUndefined();
  });

  test('a new score that ties clears the recommendation of the old one', () => {
    const [tied] = valueOf(scoredPoints(scored(50, [75, 25]), [score(50, [50, 50])]));
    expect(tied?.recommended).toBeUndefined();
    expect(tied?.confidence).toBeUndefined();
  });

  test.each([
    [[], 'leaves out f-1'],
    [[score(50, [100, 0]), score(50, [100, 0])], 'more than once'],
    [[score(50, [100, 0], 0, 'f-2')], 'was not asked about'],
    [[{ ...score(50, [100, 0]), rationale: ' ' }], 'is blank'],
    [[score(101, [100, 0])], 'the impact of f-1 is 101, not a percentage'],
    [[score(50, [101, 0])], 'a weight of f-1 is 101, not a percentage'],
    [[score(50, [-1, 2])], 'a weight of f-1 is -1, not a percentage'],
    [[score(50, [0, 0])], 'the weights of f-1 add to 0, not 100'],
    [[score(50, [60, 30])], 'the weights of f-1 add to 90, not 100'],
    [[{ ...score(50, [100, 0]), weights: [{ option: 'a', weight: 1 }] }], 'leaves out b'],
  ])('the scores %# are refused', (scores, problem) => {
    expect(scoredPoints([point()], scores).problem).toContain(problem);
  });

  test.each<[string, readonly PuniWorkflowPoint[], PuniWorkflowPoint['resolution'] | 'owner']>([
    ['high impact', scored(70, [90, 10]), 'owner'],
    ['low confidence', scored(50, [60, 40]), 'owner'],
    ['no recommendation', scored(20, [50, 50]), 'owner'],
    [
      'a small one that cannot be undone',
      scored(20, [90, 10], { options: [option('a', { reversible: false }), option('b')] }),
      'owner',
    ],
    [
      'a small one of low confidence',
      scored(20, [60, 40]),
      expect.objectContaining({ outcome: 'noted' }) as PuniWorkflowPoint['resolution'],
    ],
    [
      'a small one',
      scored(20, [90, 10]),
      expect.objectContaining({ outcome: 'noted', by: 'rule' }) as PuniWorkflowPoint['resolution'],
    ],
    [
      'the rest',
      scored(50, [90, 10]),
      expect.objectContaining({
        outcome: 'chosen',
        option: 'a',
        effect: 'change',
        by: 'rule',
      }) as PuniWorkflowPoint['resolution'],
    ],
  ])('%s is settled by rule or left to the owner', (_name, points, expected) => {
    const [settled] = settledPoints(points, defaultSettleSettings);
    if (settled === undefined) throw new Error('no point');
    expect(needsOwner(settled)).toBe(expected === 'owner');
    if (expected !== 'owner') expect(settled.resolution).toEqual(expected);
  });

  test('minConfidence notes an unsure point under ownerAt, and nothing else', () => {
    const lean = { ...defaultSettleSettings, minImpact: 50, minConfidence: 50 };
    const unsure = valueOf(scoredPoints([point()], [score(50, [40, 30], 30)]));
    expect(unsure[0]?.confidence).toBe(40);
    expect(settledPoints(unsure, lean)[0]?.resolution).toMatchObject({
      outcome: 'noted',
      reason: expect.stringContaining('confidence 40% is below 50%') as string,
    });
    expect(settledPoints(unsure, defaultSettleSettings)[0]?.resolution).toBeUndefined();
    const unsureAndBig = valueOf(scoredPoints([point()], [score(80, [40, 30], 30)]));
    expect(settledPoints(unsureAndBig, lean).map(needsOwner)).toEqual([true]);
    expect(settledPoints(scored(40, [90, 10]), lean)[0]?.resolution?.outcome).toBe('noted');
    expect(settledPoints(scored(20, [50, 50]), lean).map(needsOwner)).toEqual([true]);
    const owner = { ...lean, resolve: 'owner' as const };
    expect(settledPoints(unsure, owner)[0]?.resolution?.outcome).toBe('noted');
  });

  test('under owner, every point but a small one is the owner’s', () => {
    const settings = { ...defaultSettleSettings, resolve: 'owner' as const };
    expect(settledPoints(scored(50, [90, 10]), settings).map(needsOwner)).toEqual([true]);
    expect(settledPoints(scored(20, [90, 10]), settings).map(needsOwner)).toEqual([false]);
  });
});

describe('[p20] resolving points', () => {
  const settled = settledPoints(scored(50, [90, 10]), defaultSettleSettings);

  test('the owner overrules a rule, and an earlier verification no longer counts', () => {
    const verified = settled.map((entry) => ({
      ...entry,
      verification: { holds: true, evidence: 'x', draft: 'd1' },
    }));
    const [decided] = valueOf(
      decidedPoints(verified, [
        { point: 'f-1', outcome: 'other', text: 'Sell milk.', reason: 'Cold.' },
      ]),
    );
    expect(decided?.resolution).toEqual({
      outcome: 'other',
      text: 'Sell milk.',
      effect: 'change',
      reason: 'Cold.',
      by: 'owner',
    });
    expect(decided !== undefined && isUndone(decided, 'd1')).toBe(true);
  });

  test.each([
    [{ point: 'f-9', outcome: 'dismissed' as const, reason: 'No.' }, 'there is no point f-9'],
    [{ point: 'f-1', outcome: 'chosen' as const, option: 'z', reason: 'No.' }, 'has no option z'],
    [{ point: 'f-1', outcome: 'other' as const, reason: 'No.' }, 'the text is missing'],
  ])('the decision %# is refused', (decision, problem) => {
    expect(decidedPoints(settled, [decision]).problem).toContain(problem);
  });

  test("a decision marked as a reading is recorded as an agent's, and one without a mark as today", () => {
    const decide = (
      points: readonly PuniWorkflowPoint[],
      said: { readonly said?: 'words' | 'reading' },
    ) =>
      valueOf(
        decidedPoints(points, [{ point: 'f-1', outcome: 'dismissed', reason: 'No.', ...said }]),
      )[0];
    const reply = { point: 'f-1', outcome: 'dismissed', reason: 'No.' };
    expect(ownerDecisionSchema({ ...reply, said: 'reading' })).not.toBeInstanceOf(type.errors);
    expect(ownerDecisionSchema({ ...reply, said: 'guess' })).toBeInstanceOf(type.errors);
    const inWords = decide(settled, { said: 'words' });
    expect(inWords).toMatchObject({ said: 'words', resolution: { by: 'owner' } });
    const read = decide(settled, { said: 'reading' });
    expect(read?.resolution?.by).toBe('delegate');
    expect(read?.said).toBeUndefined();
    const unmarked = decide(inWords === undefined ? settled : [inWords], {});
    expect(unmarked?.resolution?.by).toBe('owner');
    expect(unmarked?.said).toBeUndefined();
  });

  test('overruling a change that is in the draft asks for it to be taken out, until it is seen gone', () => {
    const check = (points: readonly PuniWorkflowPoint[], holds: boolean) =>
      valueOf(
        verifiedPoints(
          points,
          'd2',
          { checks: [{ point: 'f-1', holds, evidence: 'x' }], noticed: [] },
          ['facts'],
        ),
      );
    for (const decision of [
      { outcome: 'dismissed' as const },
      { outcome: 'deferred' as const },
      { outcome: 'chosen' as const, option: 'b' },
    ]) {
      const decide = (points: readonly PuniWorkflowPoint[]) =>
        valueOf(decidedPoints(points, [{ ...decision, point: 'f-1', reason: 'No.' }]));
      const undoing = decide(check(settled, true));
      expect(undoing[0]?.resolution).toMatchObject({ effect: 'change', undo: true });
      expect(decide(check(undoing, false))[0]?.resolution?.undo).toBe(true);
      expect(undoing[0]?.resolution?.removed).toEqual(check(settled, true)[0]?.draftChanges);
      const gone = check(undoing, true);
      expect(gone[0]?.resolution?.removed).toEqual(undoing[0]?.resolution?.removed);
      expect(gone[0]?.resolution?.removed).not.toBeUndefined();
      expect(gone.some((entry) => isUndone(entry, 'd2'))).toBe(false);
      expect(decide(gone)[0]?.resolution?.undo).toBeUndefined();
    }
  });

  /** `points` with f-1 decided, checked in the draft `d2`, and given back by the applier. */
  const decideOne = (
    points: readonly PuniWorkflowPoint[],
    decision: { outcome: 'chosen' | 'other' | 'dismissed'; option?: string; text?: string },
  ) => valueOf(decidedPoints(points, [{ ...decision, point: 'f-1', reason: 'No.' }]));
  const checkOne = (points: readonly PuniWorkflowPoint[], holds: boolean) =>
    valueOf(
      verifiedPoints(
        points,
        'd2',
        { checks: [{ point: 'f-1', holds, evidence: 'x' }], noticed: [] },
        ['facts'],
      ),
    );
  const cannotOne = (points: readonly PuniWorkflowPoint[]) =>
    valueOf(
      claimApplied(points, 'd2', { applied: [], cannot: [{ point: 'f-1', why: 'It clashes.' }] }),
    );

  test('a change the applier cannot take out stays in the draft, and is asked out again', () => {
    const held = checkOne(settled, true);
    const reopened = cannotOne(decideOne(held, { outcome: 'dismissed' }));
    expect(reopened.map(needsOwner)).toEqual([true]);
    const asked = decideOne(reopened, { outcome: 'chosen', option: 'b' });
    expect(asked[0]?.resolution?.undo).toBe(true);
    const gone = checkOne(asked, true);
    expect(gone[0]?.draftChanges).toBeUndefined();
    expect(decideOne(gone, { outcome: 'dismissed' })[0]?.resolution?.undo).toBeUndefined();
    expect(decideOne(cannotOne(settled), { outcome: 'dismissed' })[0]?.resolution?.undo).toBe(
      undefined,
    );
  });

  test('another change replaces the one in the draft, and says which, until it alone is there', () => {
    const held = checkOne(settled, true);
    const milk = decideOne(held, { outcome: 'other', text: 'Sell milk.' });
    expect(milk[0]?.resolution?.replaces).toEqual(['Do a.']);
    expect(decideOne(cannotOne(milk), { outcome: 'dismissed' })[0]?.resolution?.undo).toBe(true);
    const unclear = decideOne(checkOne(milk, false), { outcome: 'other', text: 'Sell none.' });
    expect(unclear[0]?.resolution?.replaces).toEqual(['Do a.', 'Sell milk.']);
    const back = decideOne(milk, { outcome: 'chosen', option: 'a' });
    expect(back[0]?.resolution?.replaces).toEqual(['Sell milk.']);
    const replaced = checkOne(milk, true);
    expect(replaced[0]?.draftChanges).toEqual(['Sell milk.']);
    const again = decideOne(replaced, { outcome: 'chosen', option: 'a' });
    expect(again[0]?.resolution?.replaces).toEqual(['Sell milk.']);
    const same = decideOne(held, { outcome: 'chosen', option: 'a' });
    expect(same[0]?.resolution?.replaces).toBeUndefined();
    expect(decideOne(settled, { outcome: 'other', text: 'x' })[0]?.resolution?.replaces).toBe(
      undefined,
    );
  });

  test('a change that was claimed may be in the draft, though its check failed', () => {
    const claimOne = (points: readonly PuniWorkflowPoint[]) =>
      valueOf(claimApplied(points, 'd2', { applied: [{ point: 'f-1', at: 'x' }], cannot: [] }));
    const failed = checkOne(claimOne(settled), false);
    const undoing = decideOne(failed, { outcome: 'dismissed' });
    expect(undoing[0]?.resolution?.undo).toBe(true);
    expect(checkOne(claimOne(undoing), true)[0]?.draftChanges).toBeUndefined();
    const milk = decideOne(failed, { outcome: 'other', text: 'Sell milk.' });
    expect(milk[0]?.resolution?.replaces).toEqual(['Do a.']);
    expect(checkOne(claimOne(milk), true)[0]?.draftChanges).toEqual(['Sell milk.']);
  });

  test('what a later verifier notices again is not added twice', () => {
    const resolved = { checks: [], noticed: [found(' tea')] };
    expect(
      valueOf(verifiedPoints(checkOne(settled, true), 'd2', resolved, ['facts'])),
    ).toHaveLength(1);
    const reply = {
      checks: [{ point: 'f-1', holds: false, evidence: 'x' }],
      noticed: [found('Clash')],
    };
    const once = valueOf(verifiedPoints(settled, 'd2', reply, ['facts']));
    const twice = valueOf(verifiedPoints(once, 'd3', reply, ['facts']));
    expect(twice.map(({ id }) => id)).toEqual(['f-1', 'f-2']);
  });

  test('deferring and dismissing change nothing in the draft', () => {
    for (const outcome of ['deferred', 'dismissed'] as const) {
      const [decided] = valueOf(
        decidedPoints(settled, [{ point: 'f-1', outcome, reason: 'Later.' }]),
      );
      expect(decided !== undefined && isUndone(decided, 'd1')).toBe(false);
    }
  });

  test('every change is claimed once; one that cannot be made goes back to the owner', () => {
    expect(claimApplied(settled, 'd1', { applied: [], cannot: [] }).problem).toContain(
      'leaves out f-1',
    );
    const [reopened] = valueOf(
      claimApplied(settled, 'd1', { applied: [], cannot: [{ point: 'f-1', why: 'It clashes.' }] }),
    );
    expect(reopened !== undefined && needsOwner(reopened)).toBe(true);
    expect(reopened?.reopened).toBe('It clashes.');
  });

  test('a change counts as done only for the draft it was seen in', () => {
    const checks = [{ point: 'f-1', holds: true, evidence: 'body line 3' }];
    const [done] = valueOf(verifiedPoints(settled, 'd2', { checks, noticed: [] }, ['facts']));
    expect(done !== undefined && isUndone(done, 'd2')).toBe(false);
    expect(done !== undefined && isUndone(done, 'd3')).toBe(true);
    expect(verifiedPoints(settled, 'd2', { checks: [], noticed: [] }, ['facts']).problem).toContain(
      'leaves out f-1',
    );
  });

  test('what a verifier notices waits for the owner, unscored and first', () => {
    const checks = [{ point: 'f-1', holds: true, evidence: 'x' }];
    const points = valueOf(
      verifiedPoints(settled, 'd2', { checks, noticed: [found('Clash')] }, ['facts']),
    );
    expect(points.map(({ id }) => id)).toEqual(['f-1', 'f-2']);
    expect(
      settledPoints(points, defaultSettleSettings)
        .filter(needsOwner)
        .map(({ id }) => id),
    ).toEqual(['f-2']);
    expect(rankedPoints(points).map(({ id }) => id)).toEqual(['f-2', 'f-1']);
  });

  test('are written out with their options, resolution and verification', () => {
    const checks = [{ point: 'f-1', holds: false, evidence: 'not there' }];
    const text = formatPoints(
      valueOf(verifiedPoints(settled, 'd2', { checks, noticed: [] }, ['facts'])),
    );
    expect(text).toContain('### f-1 Tea');
    expect(text).toContain('- Option a: Do a. Then a. (recommended, confidence 90%)');
    expect(text).toContain('- Resolution: chosen: Do a. (rule: ');
    expect(text).toContain('- Verified: no; not there');
    expect(formatPoints([])).toBe('No points.');
  });
});

test.each([
  ['/home/ada/shop/a.ts:1', true],
  ['see /home/ada', true],
  ['/home/adam/x', false],
  ['routes.ts:9 serves /home/dashboard', false],
  ['GET /Users/42', false],
  ['Dockerfile:12 copies to /root/.ssh', false],
  ['apps/home/page.ts:3', false],
  ['apps/home/ada/shop/x.ts', false],
  ['https://example.invalid/home/ada/shop', false],
  ['file:///home/ada/shop/a.ts', true],
  ['at\n/home/ada/shop/a.ts', true],
])('[p20] a path of this host in %p: %p', (text, holds) => {
  expect(hostPathIn({ evidence: [text] }, '/home/ada/shop') !== undefined).toBe(holds);
});

test.each([
  ['src/app/main.ts:4', false],
  ['src/app/app/main.ts:4', false],
  ['https://example.invalid/app/main', false],
  ['/app/main.ts:4', true],
  ['src/app/x.ts and /app/x.ts', true],
])('[p30] a run at /app takes %p as one of its paths: %p', (text, holds) => {
  expect(hostPathIn([text], '/app') !== undefined).toBe(holds);
});

test('[p30] a run outside a home directory refuses only paths under its root', () => {
  expect(hostPathIn(['/tmp/run/a.ts'], '/tmp/run')).toBe('/tmp/run');
  expect(hostPathIn(['See /tmp/run.'], '/tmp/run')).toBe('/tmp/run');
  expect(hostPathIn(['/tmp/run.old'], '/tmp/run')).toBeUndefined();
  expect(hostPathIn(['/tmp/other/a.ts', '/home/ada/x'], '/tmp/run')).toBeUndefined();
});

test('[p20] every reply is one closed object with no union of shapes', () => {
  const schemas = {
    findReply: findReplySchema,
    mergeReply: mergeReplySchema,
    scoreReply: scoreReplySchema,
    verifyReply: verifyReplySchema,
    ownerDecision: ownerDecisionSchema,
    claims: type({ '+': 'reject', ...applyClaims }),
  };
  for (const schema of Object.values(schemas)) {
    const text = JSON.stringify(schema.toJsonSchema({ dialect: null }));
    expect(text).not.toContain('anyOf');
    expect(text).toContain('"additionalProperties":false');
  }
});

describe('[p20] the status of a point', () => {
  const chosen = { outcome: 'chosen', option: 'a', effect: 'change', reason: 'So.', by: 'owner' };
  const resolution = chosen as PuniWorkflowPoint['resolution'];
  const verified = (holds: boolean, draft: string) => ({ holds, evidence: 'Seen.', draft });

  test('derives from its other fields, a verification counting only for the draft it names', () => {
    expect(
      [
        point(),
        point({ reopened: 'Its assumption changed.' }),
        point({ resolution }),
        point({ resolution: { ...chosen, effect: 'none' } as PuniWorkflowPoint['resolution'] }),
        point({ resolution, draftChanges: ['Do a.'] }),
        point({ resolution, draftChanges: ['Do a.'], verification: verified(true, 'd1') }),
        point({ resolution, draftChanges: ['Do a.'], verification: verified(false, 'd1') }),
        point({ resolution, draftChanges: ['Do a.'], verification: verified(true, 'd0') }),
      ].map((one) => statusOf(one, 'd1')),
    ).toEqual([
      'open',
      'reopened',
      'decided',
      'decided',
      'applied',
      'verified',
      'broken',
      'applied',
    ]);
  });

  test('takes the last verification where no draft is known', () => {
    const checked = point({ resolution, verification: verified(true, 'd0') });
    expect(statusOf(checked, undefined)).toBe('verified');
  });

  test('is kept on each point, and a point already right is the same one', () => {
    const open = point({ status: 'open' });
    const [same, restated] = withStatuses([open, point({ resolution, status: 'open' })], 'd1');
    expect<PuniWorkflowPoint | undefined>(same).toBe(open);
    expect(restated?.status).toBe('decided');
  });

  test('shows in Markdown with the rounds a point was added and resolved in', () => {
    const text = formatPoints([
      point({
        status: 'decided',
        addedIn: 'S1',
        resolution: { ...chosen, round: 'S3' } as PuniWorkflowPoint['resolution'],
      }),
    ]);
    expect(text).toContain('- Status: decided\n- Added in: S1\n');
    expect(text).toContain('(owner in S3: So.)');
    expect(formatPoints([point()])).not.toContain('Status');
  });
});
