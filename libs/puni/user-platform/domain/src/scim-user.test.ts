import { describe, expect, test } from 'bun:test';

async function loadRules() {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const rules = await import('./index');
  const { decideScimAddressChange, mayManageScim, roleOfScimGroup, scimRoleOf } = rules;
  return { decideScimAddressChange, mayManageScim, roleOfScimGroup, scimRoleOf };
}

describe('[p10] what a directory gives', () => {
  test('a group gives the role its display name names, never owner', async () => {
    const { roleOfScimGroup, scimRoleOf } = await loadRules();
    expect(['Admin', ' member ', 'owner', 'engineering'].map(roleOfScimGroup)).toEqual([
      'admin',
      'member',
      undefined,
      undefined,
    ]);
    expect(scimRoleOf(['member', 'admin'])).toBe('admin');
    expect(scimRoleOf([])).toBe('member');
  });

  test('only an owner or an admin manages its connections', async () => {
    const { mayManageScim } = await loadRules();
    const roles = ['owner', 'admin', 'member', undefined] as const;
    expect(roles.map(mayManageScim)).toEqual([true, true, false, false]);
  });

  test('a new address keeps a person verified only at a verified domain of its organization', async () => {
    const { decideScimAddressChange } = await loadRules();
    const at = (domainHolder: string | undefined) =>
      decideScimAddressChange({ organization: 'first', domainHolder });
    expect(at('first')).toEqual({ outcome: 'keep-verified' });
    for (const holder of ['second', undefined]) {
      expect(at(holder)).toMatchObject({ outcome: 'refused', error: 'scim-email-outside-domains' });
    }
  });
});
