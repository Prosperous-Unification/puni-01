import { describe, expect, test } from 'bun:test';

describe("[p10] an organization's presence", () => {
  test('counts two tabs of one person as two connections, and keeps the other when one closes', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const presenceModule = await import('./presence');
    const { createPresence, enterPresence, leavePresence, presentConnectionsOf } = presenceModule;
    const presence = createPresence();
    enterPresence(presence, { organization: 'org_acme', connection: 'tab-1', person: 'ada' });
    enterPresence(presence, { organization: 'org_acme', connection: 'tab-2', person: 'ada' });
    enterPresence(presence, { organization: 'org_other', connection: 'tab-3', person: 'bo' });
    expect(presentConnectionsOf(presence, 'org_acme')).toEqual([
      { connection: 'tab-1', person: 'ada' },
      { connection: 'tab-2', person: 'ada' },
    ]);

    expect(leavePresence(presence, 'tab-1')).toBe('org_acme');
    expect(presentConnectionsOf(presence, 'org_acme')).toEqual([
      { connection: 'tab-2', person: 'ada' },
    ]);
    expect(presentConnectionsOf(presence, 'org_other')).toEqual([
      { connection: 'tab-3', person: 'bo' },
    ]);
  });

  test('forgets an organization whose last connection left, and a connection that was in none', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const presenceModule = await import('./presence');
    const { createPresence, enterPresence, leavePresence, presentConnectionsOf } = presenceModule;
    const presence = createPresence();
    enterPresence(presence, { organization: 'org_acme', connection: 'tab-1', person: 'ada' });
    expect(leavePresence(presence, 'tab-1')).toBe('org_acme');
    expect(leavePresence(presence, 'tab-1')).toBeUndefined();
    expect(presentConnectionsOf(presence, 'org_acme')).toEqual([]);
    expect(presence.connectionsByOrganization.size).toBe(0);
  });
});
