import { describe, expect, test } from 'bun:test';

describe('[p10] a request to change a member’s role', () => {
  test('names a role of the catalogue, and nothing else is kept', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { readMemberRoleRequest } = await import('./index');
    expect(readMemberRoleRequest({ role: 'admin', more: 1 })).toEqual({ value: { role: 'admin' } });
    expect(readMemberRoleRequest({ role: 'root' }).problem).toContain('a role of the catalogue');
    expect(readMemberRoleRequest(undefined).problem).toBeString();
  });
});

describe('[p10] a request to make an organization', () => {
  test('names it and its slug, and nothing else is kept', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { readOrganizationRequest } = await import('./index');
    const asked = { name: 'Acme', slug: 'acme' };
    expect(readOrganizationRequest({ ...asked, userId: 'eve' })).toEqual({ value: asked });
    expect(readOrganizationRequest({ name: 'Acme', slug: '' }).problem).toBeString();
    expect(readOrganizationRequest(undefined).problem).toBeString();
  });
});
