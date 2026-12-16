import type { PuniValueOrProblem } from '@puni-monorepo/shared-failures';

const permissions = [
  'organization.read',
  'organization.delete',
  'member.read',
  'member.manage',
  'domain.manage',
  'sso.manage',
  'scim.manage',
  'session-policy.manage',
  'activity-log.read',
  'delegation.read',
  'delegation.revoke',
  'mcp-tool.read',
  'mcp-tool.write',
] as const;

export type PuniPermission = (typeof permissions)[number];
export type PuniOrganizationRole = 'owner' | 'admin' | 'member';

interface PuniAccessCatalogue {
  readonly version: number;
  readonly permissions: readonly PuniPermission[];
  readonly roles: Readonly<Record<PuniOrganizationRole, readonly PuniPermission[]>>;
  readonly scopes: Readonly<Record<string, readonly PuniPermission[]>>;
}

/**
 * What may be permitted, and what each role and each OAuth scope opens. `delegation.*` is about
 * every delegation in the organization; people see and revoke their own without it.
 */
export const accessCatalogue: PuniAccessCatalogue = {
  version: 1,
  permissions,
  roles: {
    owner: permissions,
    admin: permissions.filter((permission) => permission !== 'organization.delete'),
    member: ['organization.read', 'member.read', 'mcp-tool.read', 'mcp-tool.write'],
  },
  scopes: {
    'mcp:read': ['mcp-tool.read'],
    'mcp:write': ['mcp-tool.write'],
  },
};

export function permissionsOfRole(role: PuniOrganizationRole): readonly PuniPermission[] {
  return accessCatalogue.roles[role];
}

export function mayReadEveryDelegation(role: PuniOrganizationRole | undefined): boolean {
  return role !== undefined && accessCatalogue.roles[role].includes('delegation.read');
}

export function mayRevokeEveryDelegation(role: PuniOrganizationRole | undefined): boolean {
  return role !== undefined && accessCatalogue.roles[role].includes('delegation.revoke');
}

export function permissionsOfScopes(
  scopes: readonly string[],
): PuniValueOrProblem<readonly PuniPermission[]> {
  const opened = new Set<PuniPermission>();
  for (const scope of scopes) {
    const scoped = Object.hasOwn(accessCatalogue.scopes, scope)
      ? accessCatalogue.scopes[scope]
      : undefined;
    if (scoped === undefined) {
      const known = Object.keys(accessCatalogue.scopes).join(', ');
      return { problem: `unknown scope ${JSON.stringify(scope)}; known: ${known}` };
    }
    for (const permission of scoped) opened.add(permission);
  }
  return { value: [...opened] };
}
