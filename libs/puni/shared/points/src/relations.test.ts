import { expect, test } from 'bun:test';
import {
  affectedBy,
  type PuniPointRelation,
  type PuniReached,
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

test('reads an older assumption as an assumes relation, once', () => {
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

test('names each relation that does not hold together', () => {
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
const ids = (reached: readonly PuniReached[]) => reached.map(({ id, effect }) => `${id}:${effect}`);

test('a change that keeps the chosen option reaches nothing', () => {
  const points = [
    point('f-1', chosen('a')),
    point('f-2', { relations: [relate('assumes', 'f-1', { option: 'a' })] }),
  ];
  expect(affectedBy(points, 'f-1', 'a')).toEqual([]);
});

test('reopens what assumes an option that stops or starts being chosen, and only that', () => {
  const points = [
    point('f-1', chosen('a')),
    point('f-2', { relations: [relate('assumes', 'f-1', { option: 'a' })] }),
    point('f-3', { relations: [relate('assumes', 'f-1', { option: 'b' })] }),
    point('f-4', { relations: [relate('assumes', 'f-1', { option: 'c' })] }),
  ];
  expect(ids(affectedBy(points, 'f-1', 'b'))).toEqual(['f-2:reopen', 'f-3:reopen']);
});

test('follows reopening to its end, through a diamond, each point once', () => {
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

test('flags what reviews a change one step away, and no further', () => {
  const points = [
    point('f-1', chosen('a')),
    point('f-2', { ...chosen('a'), relations: [relate('informs', 'f-1')] }),
    point('f-3', { relations: [relate('assumes', 'f-2', { option: 'a' })] }),
    point('f-4', { relations: [relate('precedes', 'f-1')] }),
  ];
  expect(ids(affectedBy(points, 'f-1', 'b'))).toEqual(['f-2:review']);
});

test('flags a conflict by the option it names on the changed point', () => {
  const points = [
    point('f-1', chosen('a')),
    point('f-2', { relations: [relate('conflicts', 'f-1', { option: 'a', toOption: 'b' })] }),
    point('f-3', { relations: [relate('conflicts', 'f-1', { option: 'a', toOption: 'c' })] }),
  ];
  expect(ids(affectedBy(points, 'f-1', 'b'))).toEqual(['f-2:review']);
});

test('a withdrawn answer that chose no option still reaches what rests on it', () => {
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

test('a cycle of reopening ends', () => {
  const points = [
    point('f-1', { ...chosen('a'), relations: [relate('assumes', 'f-2', { option: 'a' })] }),
    point('f-2', { ...chosen('a'), relations: [relate('assumes', 'f-1', { option: 'a' })] }),
  ];
  expect(ids(affectedBy(points, 'f-1', 'b'))).toEqual(['f-2:reopen']);
});
