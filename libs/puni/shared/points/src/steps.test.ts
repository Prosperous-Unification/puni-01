import { describe, expect, test } from 'bun:test';
import {
  type Point,
  takeChecks,
  takeClaims,
  takeFound,
  takeRecommendations,
  verifyInput,
} from './index';

const option = (id: string, reversible = true) =>
  ({ id, text: `Do ${id}.`, consequences: 'So.', effect: 'change', reversible }) as const;
const point = (over: Partial<Point> = {}): Point => ({
  id: 'f-1',
  kind: 'decision',
  title: 'Undecided',
  criteria: ['one'],
  evidence: [],
  options: [option('a', false), option('b')],
  impact: 10,
  recommended: 'a',
  confidence: 0.4,
  ...over,
});

describe('taking every recommendation', () => {
  test('takes one that is the owner’s to settle otherwise', () => {
    expect(takeRecommendations([point()])).toMatchObject([
      { resolution: { outcome: 'chosen', option: 'a', effect: 'change', by: 'rule' } },
    ]);
  });

  test.each<[string, Point]>([
    ['has none', point({ recommended: undefined })],
    ['was reopened', point({ reopened: 'It clashes.' })],
    [
      'is resolved',
      point({ resolution: { outcome: 'dismissed', effect: 'none', reason: 'No.', by: 'owner' } }),
    ],
  ])('leaves a point that %s', (_, kept) => {
    expect(takeRecommendations([kept])).toEqual([kept]);
  });
});

test('only a reply that had changes to make is a pass', () => {
  const settled = takeRecommendations([point()]);
  const applied = [{ point: 'f-1', at: 'here' }];
  expect(takeClaims({ applied }, { points: settled, passes: 1 }, 'd')).toMatchObject({
    update: { passes: 2 },
  });
  expect(takeClaims({}, { points: [], passes: 1 }, 'd')).toMatchObject({ update: { passes: 1 } });
});

test('checks count only for the draft and the changes they were asked of', () => {
  const settled = takeRecommendations([point()]);
  const criteria = [{ id: 'one', goal: 'One.' }];
  const digestOf = (points: readonly Point[], draft: string) =>
    verifyInput({}, criteria, points, draft).digest;
  const take = (digest: string) => {
    const checks = [{ point: 'f-1', holds: true, evidence: 'here' }];
    return takeChecks({ digest, checks, noticed: [] }, settled, 'new', criteria);
  };
  expect(take(digestOf(settled, 'new'))).toMatchObject({
    update: { points: [{ verification: { holds: true, draft: 'new' } }] },
  });
  const other = settled.map((one) => ({ ...one, inDraft: ['Do it otherwise.'] }));
  for (const digest of [digestOf(settled, 'old'), digestOf(other, 'new'), '']) {
    expect(take(digest)).toMatchObject({ code: 'another-digest' });
  }
});

test('evidence can be asked of every kind', () => {
  const { kind, title, criteria, evidence, options } = point();
  const candidates = [
    { kind, title, criteria: [...criteria], evidence: [...evidence], options: [...options] },
  ];
  const asked = [{ id: 'one', goal: 'One.' }];
  expect(takeFound({ run: 1, candidates }, [], asked)).toEqual({ update: { candidates } });
  expect(takeFound({ run: 1, candidates }, [], asked, true)).toEqual({
    code: 'candidates',
    reason: '"Undecided" cites no evidence',
  });
});

test('a reply counts for the run it answers alone', () => {
  const reply = { run: 1, candidates: [] };
  expect(takeFound(reply, [], [])).toEqual({ update: { added: [0] } });
  expect(takeFound(reply, [0], [])).toEqual({
    code: 'run',
    reason: 'the reply answers run 1; this is run 2',
  });
});
