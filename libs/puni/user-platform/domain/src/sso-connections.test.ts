import { describe, expect, test } from 'bun:test';

const stored = { issuer: 'https://idp.example/one', clientId: 'client-1' };

describe('[p10] the rules of SSO connection management', () => {
  test('an identity changes by a field it has, and not by one left out or the same', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { isIdentityChange } = await import('./sso-connections');
    expect(isIdentityChange(stored, { issuer: 'https://idp.example/two' })).toBe(true);
    expect(isIdentityChange(stored, { clientId: 'client-2' })).toBe(true);
    expect(isIdentityChange(stored, { issuer: stored.issuer })).toBe(false);
    expect(isIdentityChange(stored, { clientId: undefined })).toBe(false);
    expect(isIdentityChange(stored, {})).toBe(false);
  });

  test('only an enforcing organization keeps its last connection', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { isLastEnforcingConnection } = await import('./sso-connections');
    expect(isLastEnforcingConnection({ state: 'enforced', connections: 1 })).toBe(true);
    expect(isLastEnforcingConnection({ state: 'enforced', connections: 2 })).toBe(false);
    expect(isLastEnforcingConnection({ state: 'available', connections: 1 })).toBe(false);
    expect(isLastEnforcingConnection({ state: 'off', connections: 0 })).toBe(false);
  });
});
