import { describe, expect, test } from 'bun:test';
import { findCycles } from './index';

const graph = (edges: Readonly<Record<string, string>>) =>
  new Map(Object.entries(edges).map(([vertex, to]) => [vertex, new Set(to)]));

describe('[p20] findCycles', () => {
  test.each<[string, Readonly<Record<string, string>>, readonly (readonly string[])[]]>([
    ['nothing', {}, []],
    ['a diamond', { a: 'bc', b: 'd', c: 'd', d: '' }, []],
    ['a vertex that is its own successor', { a: 'a' }, []],
    ['a pair', { b: 'a', a: 'b' }, [['a', 'b']]],
    ['a ring and what leads to it', { d: 'c', c: 'a', a: 'b', b: 'c' }, [['a', 'b', 'c']]],
    [
      'two cycles',
      { d: 'c', c: 'd', b: 'a', a: 'b' },
      [
        ['a', 'b'],
        ['c', 'd'],
      ],
    ],
  ])('of %s', (_, edges, cycles) => {
    expect(findCycles(graph(edges))).toEqual(cycles);
  });

  test('a long ring does not exhaust the stack', () => {
    const size = 20_000;
    const ring = new Map(
      Array.from({ length: size }, (_, at) => [String(at), new Set([String((at + 1) % size)])]),
    );
    expect(findCycles(ring)[0]).toHaveLength(size);
  });
});

// Hosted qualification range fixture.
