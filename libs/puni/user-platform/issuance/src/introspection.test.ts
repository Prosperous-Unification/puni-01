import { describe, expect, test } from 'bun:test';
import {
  decide,
  permissionsOfRole,
  type PuniGrant,
  type PuniGrantId,
  type PuniOrganizationRole,
  type PuniPermission,
  type PuniTarget,
  targetOf,
} from '@puni-monorepo/user-platform-domain';
import type {
  PuniAccessTokenClaims,
  PuniMembership,
  PuniRefreshFamily,
  PuniSession,
} from '@puni-monorepo/user-platform-ports';

const now = new Date('2030-01-01T12:00:00Z');
const later = new Date('2030-01-02T12:00:00Z');
const earlier = new Date('2030-01-01T11:00:00Z');
const resource = 'https://mcp.example.test/mcp';
const resourceClient = 'mcp-server';

const root: PuniGrant = {
  id: 'grant_root',
  kind: 'delegation',
  organization: 'org-a',
  person: 'ada',
  agent: 'agent-root',
  client: 'client-1',
  scopes: ['mcp:read', 'mcp:write'],
  targets: ['org:org-a/mcp:notes' as PuniTarget],
  audience: resource,
  depth: 0,
  authorizedBy: 'consent',
  asThemself: false,
  version: 3,
  expiresAt: later,
  idleUntil: later,
  state: 'active',
};
const child: PuniGrant = {
  ...root,
  id: 'grant_child',
  agent: 'agent-child',
  scopes: ['mcp:read', 'mcp:write'],
  targets: ['org:org-a/mcp:notes/tool:search' as PuniTarget],
  parent: 'grant_root',
  depth: 1,
  authorizedBy: 'exchange',
  version: 1,
};
const own: PuniGrant = {
  ...root,
  id: 'grant_own',
  kind: 'self',
  agent: undefined,
  session: 'session-1',
  scopes: [],
  targets: [],
  authorizedBy: undefined,
  version: 1,
};

function claimsOf(grant: PuniGrant, changes: Partial<PuniAccessTokenClaims> = {}) {
  return {
    iss: 'http://auth.example.test',
    sub: grant.agent ?? grant.person,
    sub_profile: grant.kind === 'self' ? 'user' : 'ai_agent',
    aud: grant.audience,
    iat: 0,
    exp: 0,
    scope: grant.scopes.join(' '),
    org_id: grant.organization,
    puni_grant: grant.id,
    puni_fence: grant.version,
    ...changes,
  } satisfies PuniAccessTokenClaims;
}

/** Introspection's ports in memory, each token named by the grant whose claims it carries. */
function openIntrospection({
  grants = [root, child, own],
  role = 'member',
  roles = permissionsOfRole,
}: {
  readonly grants?: readonly PuniGrant[];
  readonly role?: PuniOrganizationRole;
  readonly roles?: (role: PuniOrganizationRole) => readonly PuniPermission[];
} = {}) {
  const stored = new Map(grants.map((grant) => [grant.id, grant]));
  const tokens = new Map<string, PuniAccessTokenClaims>(
    grants.map((grant) => [`token-of-${grant.id}`, claimsOf(grant)]),
  );
  const memberships = new Map<string, PuniMembership>([
    ['org-a/ada', { organization: 'org-a', person: 'ada', role }],
  ]);
  const sessions = new Map<string, PuniSession>([
    ['session-1', { id: 'session-1', person: 'ada', expiresAt: later }],
  ]);
  const families: PuniRefreshFamily[] = [];
  const ports = {
    clock: { now: () => now },
    subjectTokens: { claimsOf: (token: string) => Promise.resolve(tokens.get(token)) },
    grants: {
      byId: (id: PuniGrantId) => Promise.resolve(stored.get(id)),
      ancestorsOf: (id: PuniGrantId) => {
        const chain: PuniGrant[] = [];
        let parent = stored.get(id)?.parent;
        while (parent !== undefined) {
          const found = stored.get(parent);
          if (found === undefined) break;
          chain.push(found);
          parent = found.parent;
        }
        return Promise.resolve(chain);
      },
    },
    grantFamilies: {
      familiesOfGrant: (grant: PuniGrantId) =>
        Promise.resolve(families.filter((family) => family.grant === grant)),
    },
    sessions: { byId: (id: string) => Promise.resolve(sessions.get(id)) },
    memberships: {
      byKey: ({ organization, person }: { organization: string; person: string }) =>
        Promise.resolve(memberships.get(`${organization}/${person}`)),
    },
    permissionsOfRole: roles,
    audienceClientOf: (audience: string) => (audience === resource ? resourceClient : undefined),
  };
  return { ports, stored, tokens, memberships, sessions, families };
}

type Introspection = ReturnType<typeof openIntrospection>;

async function introspectAs(
  { ports }: Introspection,
  token: string,
  client: string = resourceClient,
) {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { introspect } = await import('./introspection');
  return introspect(ports, { token, client });
}

describe('[p10] introspection', () => {
  test("answers the client of the token's audience with the grant, its chain, its family and its effective set", async () => {
    const opened = openIntrospection();
    opened.families.push({
      id: 'family-1',
      grant: child.id,
      keyThumbprint: 'key-1',
      state: 'active',
    });
    opened.tokens.set('bound', claimsOf(child, { cnf: { jkt: 'key-1' } }));
    expect(await introspectAs(opened, 'bound')).toEqual({
      introspection: {
        active: true,
        sub: 'agent-child',
        subProfile: 'ai_agent',
        grant: {
          id: 'grant_child',
          kind: 'delegation',
          state: 'active',
          person: 'ada',
          organization: 'org-a',
          chain: ['grant_root'],
          version: 1,
          expiresAt: later,
        },
        family: { state: 'active' },
        effective: {
          permissions: ['mcp-tool.read', 'mcp-tool.write'],
          targets: ['org:org-a/mcp:notes/tool:search' as PuniTarget],
        },
      },
    });
    const self = await introspectAs(opened, 'token-of-grant_own');
    expect(self).toMatchObject({
      introspection: {
        sub: 'ada',
        subProfile: 'user',
        effective: { permissions: permissionsOfRole('member'), targets: ['org:org-a'] },
      },
    });
    // No refresh token renews a self grant's token.
    expect('introspection' in self && self.introspection.active && self.introspection.family).toBe(
      undefined,
    );
  });

  test("refuses, by name, a client that is not the token's audience's, and every client of an audience none is configured for", async () => {
    const opened = openIntrospection();
    expect(await introspectAs(opened, 'token-of-grant_child', 'client-1')).toEqual({
      refusal: {
        error: 'access_denied',
        error_description: `the token is for ${resource}, and only its client introspects it, not client-1`,
      },
    });
    opened.tokens.set('elsewhere', claimsOf(child, { aud: 'https://notes.example.test' }));
    expect(await introspectAs(opened, 'elsewhere')).toMatchObject({
      refusal: { error: 'access_denied' },
    });
  });

  test('answers inactive where a token is not proved, or its grant or chain, membership, session or family has ended', async () => {
    const endings: readonly (readonly [string, (opened: Introspection) => string])[] = [
      ['a token auth does not prove', () => 'forged'],
      [
        'a grant that is not stored',
        ({ tokens }) => {
          tokens.set('unknown', claimsOf({ ...child, id: 'grant_unknown' }));
          return 'unknown';
        },
      ],
      [
        'a revoked grant',
        ({ stored }) => {
          stored.set(child.id, { ...child, state: 'revoked' });
          return 'token-of-grant_child';
        },
      ],
      [
        'an ended grant',
        ({ stored }) => {
          stored.set(child.id, { ...child, expiresAt: earlier });
          return 'token-of-grant_child';
        },
      ],
      [
        'an idle grant',
        ({ stored }) => {
          stored.set(child.id, { ...child, idleUntil: earlier });
          return 'token-of-grant_child';
        },
      ],
      [
        'a revoked ancestor',
        ({ stored }) => {
          stored.set(root.id, { ...root, state: 'revoked' });
          return 'token-of-grant_child';
        },
      ],
      [
        'a removed member',
        ({ memberships }) => {
          memberships.clear();
          return 'token-of-grant_child';
        },
      ],
      [
        'a self grant whose session ended',
        ({ sessions }) => {
          sessions.clear();
          return 'token-of-grant_own';
        },
      ],
      [
        'a revoked family of its key',
        ({ families, tokens }) => {
          families.push(
            { id: 'family-1', grant: child.id, keyThumbprint: 'key-1', state: 'revoked' },
            { id: 'family-2', grant: child.id, keyThumbprint: 'key-2', state: 'active' },
          );
          tokens.set('bound', claimsOf(child, { cnf: { jkt: 'key-1' } }));
          return 'bound';
        },
      ],
      [
        'the revoked bearer family it names',
        ({ families, tokens }) => {
          families.push(
            { id: 'family-1', grant: child.id, state: 'revoked' },
            { id: 'family-2', grant: child.id, state: 'active' },
          );
          tokens.set('bearer', claimsOf(child, { puni_family: 'family-1' }));
          return 'bearer';
        },
      ],
    ];
    for (const [ending, end] of endings) {
      const opened = openIntrospection();
      const token = end(opened);
      expect([ending, await introspectAs(opened, token)]).toEqual([
        ending,
        { introspection: { active: false } },
      ]);
    }
  });

  test('judges a bearer token by the family it names, not by a revoked sibling on its grant', async () => {
    const opened = openIntrospection();
    opened.families.push(
      { id: 'family-1', grant: child.id, state: 'revoked' },
      { id: 'family-2', grant: child.id, state: 'active' },
      { id: 'family-3', grant: child.id, keyThumbprint: 'key-1', state: 'revoked' },
    );
    opened.tokens.set('bearer', claimsOf(child, { puni_family: 'family-2' }));
    expect(await introspectAs(opened, 'bearer')).toMatchObject({
      introspection: { active: true, family: { state: 'active' } },
    });
  });

  test("a role change removes a permission from every delegation's effective set, at its next introspection", async () => {
    // A catalogue in which the role taken away is all that permits writing.
    const roles = (role: PuniOrganizationRole) =>
      role === 'admin' ? permissionsOfRole(role) : (['mcp-tool.read'] as const);
    const opened = openIntrospection({ role: 'admin', roles });
    const permissions = async () =>
      Promise.all(
        ['token-of-grant_root', 'token-of-grant_child'].map(async (token) => {
          const answer = await introspectAs(opened, token);
          return 'introspection' in answer && answer.introspection.active
            ? answer.introspection.effective.permissions
            : undefined;
        }),
      );
    expect(await permissions()).toEqual([
      ['mcp-tool.read', 'mcp-tool.write'],
      ['mcp-tool.read', 'mcp-tool.write'],
    ]);
    opened.memberships.set('org-a/ada', { organization: 'org-a', person: 'ada', role: 'member' });
    expect(await permissions()).toEqual([['mcp-tool.read'], ['mcp-tool.read']]);
  });

  test('an action the person may take and the delegation does not cover is refused, naming the permission or the target', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { accessContextOf } = await import('./introspection');
    const narrow = { ...child, scopes: ['mcp:read'] };
    const { ports } = openIntrospection({ grants: [root, narrow] });
    const context = await accessContextOf(ports, narrow);
    if (context === undefined) throw new Error('the delegation is live');
    const at = (text: string) => targetOf(text).value ?? (text as PuniTarget);
    expect(decide(context, 'mcp-tool.write', at('org:org-a/mcp:notes/tool:search'))).toEqual({
      outcome: 'refused',
      reason: 'the grant lacks the permission mcp-tool.write',
    });
    expect(decide(context, 'mcp-tool.read', at('org:org-a/mcp:notes/tool:delete'))).toEqual({
      outcome: 'refused',
      reason: 'the grant does not cover the target org:org-a/mcp:notes/tool:delete',
    });
    expect(decide(context, 'mcp-tool.read', at('org:org-a/mcp:notes/tool:search'))).toEqual({
      outcome: 'allowed',
      via: ['grant_child', 'grant_root'],
    });
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { introspect } = await import('./introspection');
    const action = { permission: 'mcp-tool.write', target: at('org:org-a/mcp:notes') } as const;
    const childToken = `token-of-${narrow.id}`;
    const asked = { token: childToken, client: resourceClient, action };
    expect(await introspect(ports, asked)).toMatchObject({
      decision: { outcome: 'refused', reason: 'the grant lacks the permission mcp-tool.write' },
    });
  });

  test('a stored chain no effective grant can be computed from throws, naming the grant and the break', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { PuniGrantUnjudgeable } = await import('./failures');
    const foreign = { ...root, organization: 'org-b' };
    const opened = openIntrospection({ grants: [foreign, child] });
    opened.memberships.set('org-b/ada', { organization: 'org-b', person: 'ada', role: 'member' });
    const thrown = await introspectAs(opened, 'token-of-grant_child').catch(
      (cause: unknown) => cause,
    );
    expect(thrown).toBeInstanceOf(PuniGrantUnjudgeable);
    expect(String(thrown)).toContain(
      'the grant grant_child cannot be judged: the chain breaks at grant_child: its parent grant_root is of the organization org-b',
    );
  });
});
