import { describe, expect, test } from 'bun:test';
import { type } from 'arktype';
import {
  applyClaims,
  claimApplied,
  decidePoints,
  defaultSettleSettings,
  discoveryIsOver,
  findReply,
  formatPoints,
  isUndone,
  type Judged,
  homePathIn,
  judgeCandidates,
  mergeCandidates,
  mergeReply,
  needsOwner,
  ownerDecision,
  type Point,
  type PointCandidate,
  type PointKind,
  rankPoints,
  scorePoints,
  scoreReply,
  settlePoints,
  verifyPoints,
  verifyReply,
} from './index';

const option = (id: string, over: Partial<PointCandidate['options'][number]> = {}) => ({
  id,
  text: `Do ${id}.`,
  consequences: `Then ${id}.`,
  effect: 'change' as const,
  reversible: true,
  ...over,
});
const found = (title: string, over: Partial<PointCandidate> = {}): PointCandidate => ({
  kind: 'bug',
  title,
  criteria: ['facts'],
  evidence: ['a.ts:1 says tea'],
  options: [option('a'), option('b', { effect: 'none' })],
  ...over,
});
const point = (over: Partial<Point> = {}): Point => ({ ...found('Tea'), id: 'f-1', ...over });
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
const valueOf = <Value>(judged: Judged<Value>): Value => {
  if (judged.problem !== undefined) throw new Error(judged.problem);
  return judged.value;
};
const scored = (impact: number, weights: readonly [number, number], over: Partial<Point> = {}) =>
  valueOf(scorePoints([point(over)], [score(impact, weights)]));

describe('finding points', () => {
  test.each<[string, Partial<PointCandidate>, string]>([
    ['an unknown criterion', { criteria: ['taste'] }, 'names the unknown criterion taste'],
    ['no criterion', { criteria: [] }, 'names no criterion'],
    ['one option', { options: [option('a')] }, 'needs 2 to 5 options'],
    ['a repeated option', { options: [option('a'), option('a')] }, 'repeats an option id'],
  ])('%s is refused', (_name, over, problem) => {
    expect(judgeCandidates([found('Tea', over)], ['facts']).problem).toContain(problem);
  });

  test.each<[PointKind, boolean]>([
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
      mergeCandidates([point()], candidates, [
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
    expect(mergeCandidates([point()], [found('Tea')], [duplicate]).problem).toContain(problem);
  });

  test('discovery ends after a later run with nothing new, or at the limit', () => {
    expect(
      [[0], [2, 1], [2, 0], [0, 0], [3, 2, 1]].map((runs) => discoveryIsOver(runs, 3)),
    ).toEqual([false, false, true, true, true]);
  });
});

describe('scoring and settling points', () => {
  test('the leading option is recommended, with its share as the confidence', () => {
    expect(scored(5, [3, 1])).toMatchObject([{ recommended: 'a', confidence: 0.75, impact: 5 }]);
  });

  test('a tie, and another answer leading, recommend nothing', () => {
    expect(scored(5, [1, 1])[0]?.recommended).toBeUndefined();
    const other = valueOf(scorePoints([point()], [score(5, [1, 0], 3)]));
    expect(other[0]?.recommended).toBeUndefined();
  });

  test.each([
    [[], 'leaves out f-1'],
    [[score(5, [1, 0]), score(5, [1, 0])], 'more than once'],
    [[score(5, [1, 0], 0, 'f-2')], 'was not asked about'],
    [[score(11, [1, 0])], 'must be from 1 to 10'],
    [[score(5, [-1, 2])], 'is below 0'],
    [[score(5, [0, 0])], 'are all 0'],
    [[{ ...score(5, [1, 0]), weights: [{ option: 'a', weight: 1 }] }], 'leaves out b'],
  ])('the scores %# are refused', (scores, problem) => {
    expect(scorePoints([point()], scores).problem).toContain(problem);
  });

  test.each<[string, readonly Point[], Point['resolution'] | 'owner']>([
    ['high impact', scored(7, [9, 1]), 'owner'],
    ['low confidence', scored(5, [6, 4]), 'owner'],
    ['no recommendation', scored(2, [1, 1]), 'owner'],
    [
      'a small one that cannot be undone',
      scored(2, [9, 1], { options: [option('a', { reversible: false }), option('b')] }),
      'owner',
    ],
    [
      'a small one',
      scored(2, [9, 1]),
      expect.objectContaining({ outcome: 'noted', by: 'rule' }) as Point['resolution'],
    ],
    [
      'the rest',
      scored(5, [9, 1]),
      expect.objectContaining({
        outcome: 'chosen',
        option: 'a',
        effect: 'change',
        by: 'rule',
      }) as Point['resolution'],
    ],
  ])('%s is settled by rule or left to the owner', (_name, points, expected) => {
    const [settled] = settlePoints(points, defaultSettleSettings);
    if (settled === undefined) throw new Error('no point');
    expect(needsOwner(settled)).toBe(expected === 'owner');
    if (expected !== 'owner') expect(settled.resolution).toEqual(expected);
  });

  test('under owner, every point but a small one is the owner’s', () => {
    const settings = { ...defaultSettleSettings, resolve: 'owner' as const };
    expect(settlePoints(scored(5, [9, 1]), settings).map(needsOwner)).toEqual([true]);
    expect(settlePoints(scored(2, [9, 1]), settings).map(needsOwner)).toEqual([false]);
  });
});

describe('resolving points', () => {
  const settled = settlePoints(scored(5, [9, 1]), defaultSettleSettings);

  test('the owner overrules a rule, and an earlier verification no longer counts', () => {
    const verified = settled.map((entry) => ({
      ...entry,
      verification: { holds: true, evidence: 'x', draft: 'd1' },
    }));
    const [decided] = valueOf(
      decidePoints(verified, [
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
    expect(decidePoints(settled, [decision]).problem).toContain(problem);
  });

  test('deferring and dismissing change nothing in the draft', () => {
    for (const outcome of ['deferred', 'dismissed'] as const) {
      const [decided] = valueOf(
        decidePoints(settled, [{ point: 'f-1', outcome, reason: 'Later.' }]),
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
    const [done] = valueOf(verifyPoints(settled, 'd2', { checks, noticed: [] }, ['facts']));
    expect(done !== undefined && isUndone(done, 'd2')).toBe(false);
    expect(done !== undefined && isUndone(done, 'd3')).toBe(true);
    expect(verifyPoints(settled, 'd2', { checks: [], noticed: [] }, ['facts']).problem).toContain(
      'leaves out f-1',
    );
  });

  test('what a verifier notices waits for the owner, unscored and first', () => {
    const checks = [{ point: 'f-1', holds: true, evidence: 'x' }];
    const points = valueOf(
      verifyPoints(settled, 'd2', { checks, noticed: [found('Clash')] }, ['facts']),
    );
    expect(points.map(({ id }) => id)).toEqual(['f-1', 'f-2']);
    expect(
      settlePoints(points, defaultSettleSettings)
        .filter(needsOwner)
        .map(({ id }) => id),
    ).toEqual(['f-2']);
    expect(rankPoints(points).map(({ id }) => id)).toEqual(['f-2', 'f-1']);
  });

  test('are written out with their options, resolution and verification', () => {
    const checks = [{ point: 'f-1', holds: false, evidence: 'not there' }];
    const text = formatPoints(
      valueOf(verifyPoints(settled, 'd2', { checks, noticed: [] }, ['facts'])),
    );
    expect(text).toContain('### f-1 Tea');
    expect(text).toContain('- Option a: Do a. Then a. (recommended, confidence 0.90)');
    expect(text).toContain('- Resolution: chosen: Do a. (rule: ');
    expect(text).toContain('- Verified: no; not there');
    expect(formatPoints([])).toBe('No points.');
  });
});

test.each([
  ['/home/ada/shop/a.ts:1', true],
  ['see /Users/ada/shop', true],
  ['C:\\Users\\ada', true],
  ['/root/shop', true],
  ['apps/home/page.ts:3', false],
  ['GET /api/users/1', false],
])('a home path in %p: %p', (text, holds) => {
  expect(homePathIn({ evidence: [text] }) !== undefined).toBe(holds);
});

test('every reply is one closed object with no union of shapes', () => {
  const schemas = {
    findReply,
    mergeReply,
    scoreReply,
    verifyReply,
    ownerDecision,
    claims: type({ '+': 'reject', ...applyClaims }),
  };
  for (const schema of Object.values(schemas)) {
    const text = JSON.stringify(schema.toJsonSchema({ dialect: null }));
    expect(text).not.toContain('anyOf');
    expect(text).toContain('"additionalProperties":false');
  }
});
