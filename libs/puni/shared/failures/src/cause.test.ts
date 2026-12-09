import { describe, expect, test } from 'bun:test';
import { causeList, describeCause, errnoOf } from './cause';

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

describe('[p20] causeList', () => {
  test('joins the causes as they are, one as many, leaving a nested join for the report to follow', () => {
    const [a, b] = [new Error('a'), new Error('b')];
    const nested = new AggregateError([b]);
    expect(causeList([a]).errors).toEqual([a]);
    expect(causeList([a, nested]).errors).toEqual([a, nested]);
  });
});
