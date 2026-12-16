import { describe, expect, test } from 'bun:test';

describe('[p10] the query of the activity-log reader', () => {
  test('reads an action, an actor of each kind and a time range', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { readActivityLogQuery } = await import('./index');
    const query = new URLSearchParams({
      action: 'member.join',
      actor: 'person:ada:1',
      from: '2026-12-01T00:00:00Z',
      to: '2026-12-02T00:00:00.000Z',
    });
    expect(readActivityLogQuery(query)).toEqual({
      value: {
        action: 'member.join',
        actor: { kind: 'person', id: 'ada:1' },
        from: new Date('2026-12-01T00:00:00Z'),
        to: new Date('2026-12-02T00:00:00Z'),
      },
    });
    expect(readActivityLogQuery(new URLSearchParams({ actor: 'scim-connection:s-1' }))).toEqual({
      value: { actor: { kind: 'scim-connection', id: 's-1' } },
    });
    expect(readActivityLogQuery(new URLSearchParams({ actor: 'system' }))).toEqual({
      value: { actor: { kind: 'system' } },
    });
    expect(readActivityLogQuery(new URLSearchParams())).toEqual({ value: {} });
  });

  test('refuses an unknown actor, a date that is none and a filter it does not know, by name', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { readActivityLogQuery } = await import('./index');
    for (const [name, value] of [
      ['actor', 'robot:1'],
      ['actor', 'person:'],
      ['from', 'yesterday'],
      ['actions', 'member.join'],
    ] as const) {
      const read = readActivityLogQuery(new URLSearchParams({ [name]: value }));
      expect(read).toEqual({ problem: expect.stringContaining(name) as string });
    }
  });
});
