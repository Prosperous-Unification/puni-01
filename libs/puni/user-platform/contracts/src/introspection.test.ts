import { describe, expect, test } from 'bun:test';
import type { PuniTarget } from '@puni-monorepo/user-platform-domain';
import type { PuniIntrospectionBody } from './index';

const active: Extract<PuniIntrospectionBody, { active: true }> = {
  active: true,
  sub: 'agent-1',
  sub_profile: 'ai_agent',
  grant: {
    id: 'grant_child',
    kind: 'delegation',
    state: 'active',
    person: 'person-1',
    organization: 'org-a',
    chain: ['grant_root'],
    version: 2,
    expiresAt: '2030-01-02T00:00:00.000Z',
  },
  family: { state: 'active' },
  effective: { permissions: ['mcp-tool.read'], targets: ['org:org-a/mcp:notes' as PuniTarget] },
};

describe('[p20] the introspection request', () => {
  test("keeps the token and its hint and drops the client's credentials", async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { readIntrospectionRequest } = await import('./index');
    const given = { token: 'token-1', token_type_hint: 'access_token' };
    expect(readIntrospectionRequest({ ...given, client_assertion: 'assertion-1' })).toEqual({
      value: given,
    });
    expect(readIntrospectionRequest({ token: '' }).problem).toStartWith('token must be');
  });

  test('takes an action as a permission and a target together, and refuses either alone', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { readIntrospectionRequest } = await import('./index');
    const action = { permission: 'mcp-tool.read', target: 'org:org-a/mcp:notes' };
    const read: unknown = readIntrospectionRequest({ token: 'token-1', ...action }).value;
    expect(read).toEqual({ token: 'token-1', ...action });
    expect(
      readIntrospectionRequest({ token: 'token-1', permission: 'mcp-tool.read' }).problem,
    ).toContain('given with target, or neither');
    expect(
      readIntrospectionRequest({ token: 'token-1', ...action, permission: 'mcp-tool.delete' })
        .problem,
    ).toContain('permission');
  });
});

describe('[p20] the introspection answer', () => {
  test('reads an inactive answer, and an active one with its grant, family and effective set', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { readIntrospectionBody } = await import('./index');
    expect(readIntrospectionBody({ active: false })).toEqual({ value: { active: false } });
    expect(readIntrospectionBody(active)).toEqual({ value: active });
    // As JSON has it, with no family at all.
    const renewedByNothing: unknown = JSON.parse(JSON.stringify({ ...active, family: undefined }));
    const read: unknown = readIntrospectionBody(renewedByNothing).value;
    expect(read).toEqual(renewedByNothing);
  });

  test.each([
    ['a permission the catalogue does not know', { permissions: ['mcp-tool.delete'], targets: [] }],
    ['a target that is none', { permissions: [], targets: ['mcp:notes'] }],
  ])('refuses %s, naming where it is', async (_name, effective) => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { readIntrospectionBody } = await import('./index');
    const body: unknown = { ...active, effective };
    expect(readIntrospectionBody(body).problem).toContain('effective.');
  });
});
