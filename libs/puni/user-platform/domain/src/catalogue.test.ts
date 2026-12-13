import { describe, expect, test } from 'bun:test';

/** Each version of the catalogue with the digest of what it held, so a change takes a new version. */
const versions: Readonly<Record<number, string>> = {
  1: '860b1d0f8a9fb2eeb893154a3c134daf2f024d35ff1a6ee1a1b9fb6c4435e75e',
};

describe('[p10] the access catalogue', () => {
  test('its contents are those of its version; a change adds a version and its digest', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { accessCatalogue } = await import('./index');
    const { version, ...held } = accessCatalogue;
    const digest = new Bun.CryptoHasher('sha256').update(JSON.stringify(held)).digest('hex');
    expect({ version, digest }).toEqual({ version, digest: versions[version] ?? 'no digest' });
    expect(version).toBe(Math.max(...Object.keys(versions).map(Number)));
  });

  test('only an owner deletes the organization, and a member administers nothing', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { permissionsOfRole } = await import('./index');
    expect(permissionsOfRole('owner')).toContain('organization.delete');
    expect(permissionsOfRole('admin')).not.toContain('organization.delete');
    const administering = ['manage', 'delete', 'revoke'];
    expect(
      permissionsOfRole('member').filter((name) =>
        administering.includes(name.split('.')[1] ?? ''),
      ),
    ).toEqual([]);
    expect(permissionsOfRole('member')).not.toContain('activity-log.read');
  });

  test('scopes open their permissions once each, and an unknown one is refused by name', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { permissionsOfScopes } = await import('./index');
    expect(permissionsOfScopes(['mcp:read', 'mcp:write', 'mcp:read'])).toEqual({
      value: ['mcp-tool.read', 'mcp-tool.write'],
    });
    expect(permissionsOfScopes(['toString']).problem).toContain('unknown scope "toString"');
  });
});
