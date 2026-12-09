import { describe, expect, test } from 'bun:test';
import { causeList, describeCause, errnoOf, flatCauses } from './cause';

describe('[p20] describeCause', () => {
  test.each([
    ['an Error, by its message', new Error('the disk is full'), 'the disk is full'],
    ['a string, as it is', 'refused', 'refused'],
    ['a number', 42, '42'],
    ['an object with a message, by it', { message: 'the plan moved', code: 7 }, 'the plan moved'],
    ['any other object, as JSON', { status: 503 }, '{"status":503}'],
    ['undefined', undefined, 'undefined'],
  ])('reads %s', (_name, cause, text) => {
    expect(describeCause(cause)).toBe(text);
  });
});

describe('[p20] errnoOf', () => {
  test('reads a Node code, and nothing from a value without one', () => {
    expect([
      errnoOf(Object.assign(new Error('x'), { code: 'EEXIST' })),
      errnoOf(new Error('x')),
      errnoOf('ENOENT'),
    ]).toEqual(['EEXIST', undefined, undefined]);
  });
});

describe('[p20] flatCauses and causeList', () => {
  test('unpack AggregateErrors, so one cause and many read alike', () => {
    const [a, b, c] = [new Error('a'), new Error('b'), new Error('c')];
    expect(flatCauses([a, new AggregateError([b, new AggregateError([c])])])).toEqual([a, b, c]);
    expect(causeList([a]).errors).toEqual([a]);
  });
});
