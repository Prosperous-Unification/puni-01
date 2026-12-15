import { describe, expect, test } from 'bun:test';

describe('[p10] a deadlock', () => {
  test('is told by PostgreSQL’s code, also where an error wraps it, and nothing else is one', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { isDeadlock } = await import('./deadlocks');
    const ended = Object.assign(new Error('deadlock detected'), { code: '40P01' });
    expect(isDeadlock(ended)).toBe(true);
    expect(isDeadlock(new Error('failed query', { cause: ended }))).toBe(true);
    const taken = Object.assign(new Error('duplicate key'), { code: '23505' });
    expect(isDeadlock(new Error('failed query', { cause: taken }))).toBe(false);
    expect(isDeadlock(undefined)).toBe(false);
  });
});
