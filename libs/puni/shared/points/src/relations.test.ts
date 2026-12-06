import { expect, test } from 'bun:test';
import { relationProblems, relationsOf } from './relations';
import type { Point } from './point';

const option = (id: string) => ({
  id,
  text: id,
  consequences: 'So.',
  effect: 'none' as const,
  reversible: true,
});
const point = (id: string, over: Partial<Point> = {}): Point => ({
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
