import { describe, expect, test } from 'bun:test';
import type { PuniOrganizationRole } from '@puni-monorepo/user-platform-domain';
import type { PuniActivity, PuniActivityFilter } from '@puni-monorepo/user-platform-ports';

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

describe('[p10] the activity-log reader', () => {
  const portsOf = (role: PuniOrganizationRole | undefined) => {
    const asked: PuniActivityFilter[] = [];
    return {
      asked,
      ports: {
        memberships: {
          byKey: ({ organization, person }: { organization: string; person: string }) =>
            Promise.resolve(role && { organization, person, role }),
        },
        organizations: {
          activityMatching: (filter: PuniActivityFilter) => {
            asked.push(filter);
            return Promise.resolve([]);
          },
        },
      },
    };
  };
  const query = { action: 'member.join', actor: { kind: 'system' }, from: new Date(0) } as const;

  test("reads an owner's or admin's filter in the organization, bounded to one page", async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { activityShownTo, activityPageRows } = await import('./index');
    for (const role of ['owner', 'admin'] as const) {
      const { asked, ports } = portsOf(role);
      expect(await activityShownTo(ports, { organization: 'org-1', person: 'eve', query })).toEqual(
        {
          activity: [],
        },
      );
      expect(asked).toEqual([{ ...query, organization: 'org-1', limit: activityPageRows }]);
    }
  });

  test('refuses a member and an outsider by name, reading nothing', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { activityShownTo } = await import('./index');
    for (const role of ['member', undefined] as const) {
      const { asked, ports } = portsOf(role);
      expect(
        await activityShownTo(ports, { organization: 'org-1', person: 'eve', query }),
      ).toMatchObject({ refusal: { error: 'not-permitted' } });
      expect(asked).toEqual([]);
    }
  });
});

// Hosted qualification range fixture.
