import { describe, expect, test } from 'bun:test';

const windowStart = new Date('2026-12-15T06:00:00Z');
const rule = { window: 60, max: 3 };

describe('[p10] the answer of a rate limit', () => {
  test('admits every request up to the limit, the last of them too', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { rateAnswerOf } = await import('./index');
    const answers = [1, 2, 3].map((count) =>
      rateAnswerOf({ count, windowStart }, rule, windowStart),
    );
    expect(answers).toEqual([1, 2, 3].map(() => ({ outcome: 'admitted' })));
  });

  test('limits one beyond it, until its window ends, in whole seconds and never less than one', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { rateAnswerOf } = await import('./index');
    const after = (ms: number) => new Date(windowStart.getTime() + ms);
    expect(rateAnswerOf({ count: 4, windowStart }, rule, after(10_500))).toEqual({
      outcome: 'limited',
      retryAfterSeconds: 50,
    });
    expect(rateAnswerOf({ count: 9, windowStart }, rule, after(60_000))).toEqual({
      outcome: 'limited',
      retryAfterSeconds: 1,
    });
  });
});
