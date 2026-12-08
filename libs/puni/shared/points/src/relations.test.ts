import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import {
  affectedBy,
  editedRelations,
  followChanges,
  type PuniPointRelation,
  type PuniReachedPoint,
  relationKinds,
  relationProblems,
  relationsOf,
} from './relations';
import type { PuniWorkflowPoint } from './point';

const option = (id: string) => ({
  id,
  text: id,
  consequences: 'So.',
  effect: 'none' as const,
  reversible: true,
});
const point = (id: string, over: Partial<PuniWorkflowPoint> = {}): PuniWorkflowPoint => ({
  id,
  kind: 'decision',
  title: id,
  criteria: [],
  evidence: [],
  options: [option('a'), option('b')],
  ...over,
});

test('[p30] reads an older assumption as an assumes relation, once', () => {
  const held = point('f-2', {
    assumes: [
      { point: 'f-1', option: 'a' },
      { point: 'f-3', option: 'b' },
    ],
    relations: [{ kind: 'assumes', to: 'f-1', option: 'a', why: 'Brewed.' }],
  });
  expect(relationsOf(held)).toEqual([
    { kind: 'assumes', to: 'f-1', option: 'a', why: 'Brewed.' },
    { kind: 'assumes', to: 'f-3', option: 'b', why: '' },
  ]);
});

test('[p20] names each relation that does not hold together', () => {
  const points = [
    point('f-1'),
    point('f-2', {
      relations: [
        { kind: 'informs', to: 'f-2', why: 'Self.' },
        { kind: 'informs', to: 'f-1', option: 'a', why: 'Extra.' },
        { kind: 'conflicts', to: 'f-1', option: 'z', toOption: 'a', why: 'Own.' },
        { kind: 'precedes', to: 'f-9', why: 'Gone.' },
      ],
    }),
  ];
  expect(relationProblems(points)).toEqual([
    'the informs relation of f-2 to f-2 names the point itself',
    'the informs relation of f-2 to f-1 takes no option',
    'the conflicts relation of f-2 to f-1 names z, which f-2 does not offer',
    'the precedes relation of f-2 to f-9 names a point that is not in the plan',
  ]);
});

const chosen = (option: string) => ({
  resolution: {
    outcome: 'chosen' as const,
    option,
    effect: 'none' as const,
    reason: 'So.',
    by: 'owner' as const,
  },
});
const relate = (
  kind: PuniPointRelation['kind'],
  to: string,
  over: Partial<PuniPointRelation> = {},
) => ({
  kind,
  to,
  why: 'So.',
  ...over,
});
const ids = (reached: readonly PuniReachedPoint[]) =>
  reached.map(({ id, effect }) => `${id}:${effect}`);

test('[p20] a change that keeps the chosen option reaches nothing', () => {
  const points = [
    point('f-1', chosen('a')),
    point('f-2', { relations: [relate('assumes', 'f-1', { option: 'a' })] }),
  ];
  expect(affectedBy(points, 'f-1', 'a')).toEqual([]);
});

test('[p20] reopens what assumes an option that stops or starts being chosen, and only that', () => {
  const points = [
    point('f-1', chosen('a')),
    point('f-2', { relations: [relate('assumes', 'f-1', { option: 'a' })] }),
    point('f-3', { relations: [relate('assumes', 'f-1', { option: 'b' })] }),
    point('f-4', { relations: [relate('assumes', 'f-1', { option: 'c' })] }),
  ];
  expect(ids(affectedBy(points, 'f-1', 'b'))).toEqual(['f-2:reopen', 'f-3:reopen']);
});

test('[p30] follows reopening to its end, through a diamond, each point once', () => {
  const points = [
    point('f-1', chosen('a')),
    point('f-2', { ...chosen('a'), relations: [relate('assumes', 'f-1', { option: 'a' })] }),
    point('f-3', { ...chosen('b'), relations: [relate('assumes', 'f-1', { option: 'a' })] }),
    point('f-4', {
      relations: [
        relate('assumes', 'f-2', { option: 'a' }),
        relate('assumes', 'f-3', { option: 'b' }),
      ],
    }),
  ];
  expect(ids(affectedBy(points, 'f-1', 'b'))).toEqual(['f-2:reopen', 'f-3:reopen', 'f-4:reopen']);
});

test('[p20] flags what reviews a change one step away, and no further', () => {
  const points = [
    point('f-1', chosen('a')),
    point('f-2', { ...chosen('a'), relations: [relate('informs', 'f-1')] }),
    point('f-3', { relations: [relate('assumes', 'f-2', { option: 'a' })] }),
    point('f-4', { relations: [relate('precedes', 'f-1')] }),
  ];
  expect(ids(affectedBy(points, 'f-1', 'b'))).toEqual(['f-2:review']);
});

test('[p20] flags a conflict by the option it names on the changed point', () => {
  const points = [
    point('f-1', chosen('a')),
    point('f-2', { relations: [relate('conflicts', 'f-1', { option: 'a', toOption: 'b' })] }),
    point('f-3', { relations: [relate('conflicts', 'f-1', { option: 'a', toOption: 'c' })] }),
  ];
  expect(ids(affectedBy(points, 'f-1', 'b'))).toEqual(['f-2:review']);
});

test('[p30] a withdrawn answer that chose no option still reaches what rests on it', () => {
  const other = {
    resolution: {
      outcome: 'other' as const,
      text: 'Coffee.',
      effect: 'change' as const,
      reason: 'So.',
      by: 'owner' as const,
    },
  };
  const points = [
    point('f-1', other),
    point('f-2', { ...other, relations: [relate('refines', 'f-1')] }),
    point('f-3', {
      ...other,
      relations: [relate('assumes', 'f-2', { option: 'a' }), relate('informs', 'f-1')],
    }),
  ];
  expect(ids(affectedBy(points, 'f-1'))).toEqual(['f-2:review', 'f-3:review']);
});

test('[p30] a cycle of reopening ends', () => {
  const points = [
    point('f-1', { ...chosen('a'), relations: [relate('assumes', 'f-2', { option: 'a' })] }),
    point('f-2', { ...chosen('a'), relations: [relate('assumes', 'f-1', { option: 'a' })] }),
  ];
  expect(ids(affectedBy(points, 'f-1', 'b'))).toEqual(['f-2:reopen']);
});

const chose = (id: string, by: 'owner' | 'rule' = 'owner') => ({
  outcome: 'chosen' as const,
  option: id,
  effect: 'none' as const,
  reason: 'So.',
  by,
});

test('[p20] a decision taken anew reopens what assumes it and flags what it informs', () => {
  const before = [
    point('f-1', { resolution: chose('a', 'rule') }),
    point('f-2', {
      resolution: chose('b'),
      relations: [{ kind: 'assumes', to: 'f-1', option: 'a', why: 'Brewed.' }],
    }),
    point('f-3', {
      resolution: chose('a'),
      relations: [{ kind: 'informs', to: 'f-1', why: 'Seen.' }],
    }),
    point('f-4', {
      resolution: chose('a'),
      relations: [{ kind: 'assumes', to: 'f-2', option: 'b', why: 'Poured.' }],
    }),
  ];
  const after = before.map((one) => (one.id === 'f-1' ? { ...one, resolution: chose('b') } : one));
  const { points, flagged } = followChanges(before, after);
  expect(points.map(({ id, resolution, reopened }) => [id, resolution?.option, reopened])).toEqual([
    ['f-1', 'b', undefined],
    ['f-2', undefined, 'f-1 was decided anew, which it assumes'],
    ['f-3', 'a', undefined],
    ['f-4', undefined, 'f-2 was decided anew, which it assumes'],
  ]);
  expect(flagged).toEqual([{ id: 'f-3', effect: 'review', from: 'f-1', kind: 'informs' }]);
});

test('[p20] a point decided in the same change keeps that decision', () => {
  const before = [
    point('f-1', { resolution: chose('a') }),
    point('f-2', {
      resolution: chose('b'),
      relations: [{ kind: 'assumes', to: 'f-1', option: 'a', why: 'Brewed.' }],
    }),
  ];
  const after = [
    { ...before[0], resolution: chose('b') },
    { ...before[1], resolution: chose('a') },
  ] as PuniWorkflowPoint[];
  expect(followChanges(before, after)).toEqual({ points: after, flagged: [] });
});

test('[p30] a decision taken again as it was reaches nothing', () => {
  const before = [
    point('f-1', { resolution: chose('a') }),
    point('f-2', {
      resolution: chose('b'),
      relations: [{ kind: 'assumes', to: 'f-1', option: 'a', why: 'Brewed.' }],
    }),
  ];
  expect(followChanges(before, before)).toEqual({ points: before, flagged: [] });
});

test('[p20] the owner adds and takes away relations, each checked', () => {
  const first = point('f-1');
  const second = point('f-2', { assumes: [{ point: 'f-1', option: 'a' }] });
  const points = [first, second];
  const assumes = { kind: 'assumes', to: 'f-1', option: 'a', why: 'Brewed.' } as const;
  expect(
    editedRelations(points, {
      relate: [{ point: 'f-1', kind: 'informs', to: 'f-2', why: 'Seen.' }],
    }),
  ).toEqual({
    points: [
      {
        ...first,
        relations: [{ kind: 'informs', to: 'f-2', why: 'Seen.' }],
        assumes: undefined,
      },
      second,
    ],
  });
  const taken = editedRelations(points, {
    unrelate: [{ point: 'f-2', kind: 'assumes', to: 'f-1' }],
  });
  expect('points' in taken ? taken.points[1] : undefined).toEqual({
    ...second,
    relations: [],
    assumes: undefined,
  });
  expect(editedRelations(points, { relate: [{ point: 'f-2', ...assumes }] })).toEqual({
    problem: 'f-2 already holds the assumes relation to f-1',
  });
  expect(
    editedRelations(points, { unrelate: [{ point: 'f-1', kind: 'informs', to: 'f-2' }] }),
  ).toEqual({
    problem: 'f-1 holds no informs relation to f-2',
  });
  expect(
    editedRelations(points, { relate: [{ point: 'f-1', kind: 'informs', to: 'f-9', why: 'No.' }] }),
  ).toEqual({
    problem: 'the informs relation of f-1 to f-9 names a point that is not in the plan',
  });
});

describe('[p30] the decision-graphs page', () => {
  test('its table has one row per relation kind, in order, with what the kind does when the other changes', () => {
    const page = readFileSync(
      new URL('../../../../../wiki/concepts/decision-graphs.md', import.meta.url),
      'utf8',
    );
    const rows = [...page.matchAll(/^\| `([a-z]+)` +\|[^|]+\| ([^|]+?) +\|$/gmu)].map(
      ([, kind = '', changes = '']) => [kind, changes],
    );
    const changes = {
      reopen: 'reopened, scored again',
      review: 'flagged for review',
      order: 'nothing',
    };
    expect(rows).toEqual(
      Object.entries(relationKinds).map(([kind, { effect }]) => [kind, changes[effect]]),
    );
  });
});
