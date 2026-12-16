import { describe, expect, test } from 'bun:test';

describe("[p20] an organization's DCR setting", () => {
  test('is read as allowed or refused', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { readDcrSettingRequest } = await import('./index');
    expect(readDcrSettingRequest({ dcr: 'refused' })).toEqual({ value: { dcr: 'refused' } });
    expect(readDcrSettingRequest({ dcr: true }).problem).toMatch(/dcr/u);
  });
});
