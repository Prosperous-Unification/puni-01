import { describe, expect, test } from 'bun:test';
import type { PuniActivity } from '@puni-monorepo/user-platform-ports';

describe('[p10] the activity-log writer', () => {
  test('writes the row it is given with the time of the clock', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { recordActivity } = await import('./index');
    const at = new Date('2026-12-15T10:00:00Z');
    const written: PuniActivity[] = [];
    const ports = {
      clock: { now: () => at },
      organizations: {
        addActivity: (activity: PuniActivity) => {
          written.push(activity);
          return Promise.resolve();
        },
      },
    };
    const activity = {
      organization: 'org-1',
      actor: { kind: 'system' },
      action: 'member.join',
      target: 'member:eve',
      summary: 'joined as member',
    } as const;
    await recordActivity(ports, activity);
    expect(written).toEqual([{ ...activity, at }]);
  });
});
