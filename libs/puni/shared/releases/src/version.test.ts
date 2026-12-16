import { expect, test } from 'bun:test';

const id = 'a05afce5d1c24f7a8b90e1f2a3b4c5d6e7f80912';

test('[p20] a commit gives one version in any time zone', async () => {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { versionOf } = await import('./version');
  const machineZone = process.env['TZ'];
  try {
    for (const zone of ['UTC', 'Pacific/Kiritimati', 'Pacific/Pago_Pago']) {
      process.env['TZ'] = zone;
      for (const [committedAt, version] of [
        ['2026-12-14T23:30:00Z', '2026.12.14-a05afce5'],
        ['2026-12-15T13:30:00+14:00', '2026.12.14-a05afce5'],
        ['2026-12-14T23:30:00-05:00', '2026.12.15-a05afce5'],
      ] as const) {
        const given = versionOf({ id, committedAt: new Date(committedAt) });
        expect([zone, committedAt, given]).toEqual([zone, committedAt, version]);
      }
    }
  } finally {
    if (machineZone === undefined) delete process.env['TZ'];
    else process.env['TZ'] = machineZone;
  }
});

// Hosted qualification range fixture.
