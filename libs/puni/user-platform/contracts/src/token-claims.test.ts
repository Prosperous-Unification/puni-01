import { describe, expect, test } from 'bun:test';

describe('[p10] the claims of access tokens', () => {
  test('reserves those auth writes, and every puni_ claim', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { isReservedClaim } = await import('./index');
    for (const name of ['sub', 'sub_profile', 'act', 'org_id', 'puni_grant', 'puni_anything']) {
      expect([name, isReservedClaim(name)]).toEqual([name, true]);
    }
    for (const name of ['aud', 'cnf', 'scope', 'client_id', 'jti']) {
      expect([name, isReservedClaim(name)]).toEqual([name, true]);
    }
    expect(isReservedClaim('tenant_tier')).toBe(false);
    expect(isReservedClaim('punish')).toBe(false);
  });
});
