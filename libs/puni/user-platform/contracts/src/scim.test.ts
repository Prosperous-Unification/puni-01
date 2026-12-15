import { describe, expect, test } from 'bun:test';

describe('[p10] a request to pair an SSO connection with a SCIM connection', () => {
  test('names the SCIM connection and the claim, and nothing else is kept', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { readScimPairingRequest } = await import('./index');
    const asked = { scimConnection: 'directory', externalIdClaim: 'preferred_username' };
    expect(readScimPairingRequest({ ...asked, organizationId: 'other' })).toEqual({ value: asked });
    expect(readScimPairingRequest({ ...asked, externalIdClaim: '' }).problem).toBeString();
    expect(readScimPairingRequest(undefined).problem).toBeString();
  });
});
