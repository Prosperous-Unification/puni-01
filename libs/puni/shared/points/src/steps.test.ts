import { describe, expect, test } from 'bun:test';
import { type Point, takeClaims, takeFound, takeRecommendations } from './index';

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
