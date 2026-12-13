import { describe, expect, test } from 'bun:test';
import type { PuniGrant, PuniGrantKind } from './index';

const grant: PuniGrant = {
  id: 'grant_1',
  kind: 'delegation',
  organization: 'A',
  person: 'person-1',
  agent: 'agent-1',
  scopes: ['mcp:read'],
  targets: [],
  audience: 'https://mcp.example.test',
  depth: 0,
  authorizedBy: 'consent',
  asThemself: false,
  version: 1,
  expiresAt: new Date('2030-01-02T00:00:00Z'),
  idleUntil: new Date('2030-01-01T00:00:00Z'),
  state: 'active',
};

describe('[p10] grant kinds', () => {
  test('a self grant acts as the person by role, a delegation as an agent by scopes', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { grantKindOf } = await import('./index');
    expect(grantKindOf('self')).toEqual({ value: { principalKind: 'user', authority: 'role' } });
    expect(grantKindOf('delegation')).toEqual({
      value: { principalKind: 'ai_agent', authority: 'scopes' },
    });
  });

  test.each(['autonomous', '', 'toString', '__proto__'])(
    'the unknown kind %p is refused by name',
    async (name) => {
      // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
      const { grantKindOf } = await import('./index');
      expect(grantKindOf(name)).toEqual({
        problem: `unknown grant kind "${name}"; known: self, delegation`,
      });
    },
  );

  test('a kind only a test knows needs a registry entry and the same row', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { decide, grantKinds, targetOf } = await import('./index');
    const { value: target, problem } = targetOf('org:A/mcp:demo');
    if (target === undefined) throw new Error(problem);
    const row: PuniGrant = { ...grant, kind: 'fixture', targets: [target] };
    const context = { grant: row, ancestors: [], rolePermissions: ['mcp-tool.read'] as const };
    expect(decide(context, 'mcp-tool.read', target)).toEqual({
      outcome: 'refused',
      reason: 'unknown grant kind "fixture"; known: self, delegation',
    });
    const fixture: PuniGrantKind = { principalKind: 'ai_agent', authority: 'scopes' };
    expect(
      decide({ ...context, kinds: { ...grantKinds, fixture } }, 'mcp-tool.read', target),
    ).toEqual({
      outcome: 'allowed',
      via: ['grant_1'],
    });
  });
});
