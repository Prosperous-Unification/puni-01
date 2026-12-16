import { afterEach, describe, expect, test } from 'bun:test';

const zoneBefore = process.env['TZ'];

describe('[p10] the dates the activity log is filtered by', () => {
  afterEach(() => {
    if (zoneBefore === undefined) delete process.env['TZ'];
    else process.env['TZ'] = zoneBefore;
  });

  test('end at the next calendar day’s midnight, across a change of daylight saving time too', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { activityQueryOf } = await import('./activity-query');
    process.env['TZ'] = 'Europe/Berlin';
    const filled = (from: string, to: string) => {
      const form = new FormData();
      for (const [name, value] of Object.entries({ action: '', actor: ' ', from, to })) {
        form.set(name, value);
      }
      return activityQueryOf(form);
    };
    // 2026-03-29 has 23 hours in Berlin, 2026-10-25 has 25, and 2026-06-10 has 24.
    expect(filled('2026-03-29', '2026-03-29')).toEqual({
      from: '2026-03-28T23:00:00.000Z',
      to: '2026-03-29T22:00:00.000Z',
    });
    expect(filled('2026-10-25', '2026-10-25')).toEqual({
      from: '2026-10-24T22:00:00.000Z',
      to: '2026-10-25T23:00:00.000Z',
    });
    expect(filled('', '2026-06-10')).toEqual({ to: '2026-06-10T22:00:00.000Z' });
    expect(filled('', '2026-12-31')).toEqual({ to: '2026-12-31T23:00:00.000Z' });
    expect(activityQueryOf(undefined)).toEqual({});
  });
});
