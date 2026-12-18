import { describe, expect, test } from 'bun:test';
import type { PuniGrant } from '@puni-monorepo/user-platform-domain';
import type { PuniAccessTokenClaims } from '@puni-monorepo/user-platform-ports';

const now = new Date('2026-12-15T10:00:00Z');
const nowSeconds = now.getTime() / 1000;
const resource = 'https://mcp.example.test/mcp';

const delegation: PuniGrant = {
  id: 'grant_delegation',
  kind: 'delegation',
  organization: 'org-a',
  person: 'person-ada',
  agent: 'agent-scribe',
  client: 'client-1',
  scopes: ['mcp:read', 'mcp:write'],
  targets: [],
  audience: resource,
  depth: 0,
  authorizedBy: 'consent',
  asThemself: false,
  version: 3,
  expiresAt: new Date('2026-12-16T10:00:00Z'),
  idleUntil: new Date('2026-12-16T10:00:00Z'),
  state: 'active',
};
const selfGrant: PuniGrant = {
  ...delegation,
  id: 'grant_self',
  kind: 'self',
  session: 'session-1',
  // A self grant names the person alone, whatever else its row holds.
  agent: 'agent-scribe',
  client: undefined,
  authorizedBy: undefined,
};

/** Mints `grant` with a signer that answers the claims it was given as JSON. */
async function mintClaims(
  grant: PuniGrant,
  options: { readonly resource: string; readonly keyThumbprint?: string } = { resource },
) {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { mint } = await import('./mint');
  const signed: PuniAccessTokenClaims[] = [];
  const ports = {
    issuer: 'http://auth.example.test',
    clock: { now: () => now },
    tokenSigner: {
      sign: (claims: PuniAccessTokenClaims) => {
        signed.push(claims);
        return Promise.resolve(JSON.stringify(claims));
      },
    },
  };
  const minted = await mint(ports, grant, options);
  return { minted, signed };
}

describe('[p10] mint', () => {
  test("names a delegation's agent with sub_profile ai_agent and its person as act", async () => {
    const { minted, signed } = await mintClaims(delegation);
    expect(minted.problem).toBeUndefined();
    expect(signed).toEqual([
      {
        iss: 'http://auth.example.test',
        sub: 'agent-scribe',
        sub_profile: 'ai_agent',
        aud: resource,
        iat: nowSeconds,
        exp: nowSeconds + 300,
        scope: 'mcp:read mcp:write',
        client_id: 'client-1',
        org_id: 'org-a',
        puni_grant: 'grant_delegation',
        puni_fence: 3,
        act: { sub: 'person-ada' },
        cnf: undefined,
      },
    ]);
    expect(minted.value).toEqual({ token: JSON.stringify(signed[0]), expiresIn: 300 });
  });

  test('names the person of a self grant with sub_profile user, though its row names an agent', async () => {
    const { signed } = await mintClaims(selfGrant);
    expect(signed).toMatchObject([{ sub: 'person-ada', sub_profile: 'user', act: undefined }]);
  });

  test('takes sub and sub_profile from the grant row alone, whatever else it is given', async () => {
    const thumbprint = 'NzbLsXh8uDCcd-6MNwXF4W_7noWXFZAfHkxZsRGC9Xs';
    const bound = await mintClaims(delegation, { resource, keyThumbprint: thumbprint });
    const plain = await mintClaims(delegation);
    const subjectOf = ({ sub, sub_profile, act }: PuniAccessTokenClaims) => ({
      sub,
      sub_profile,
      act,
    });
    expect(bound.signed.map(subjectOf)).toEqual(plain.signed.map(subjectOf));
    expect(bound.signed[0]?.cnf).toEqual({ jkt: thumbprint });
    const otherAgent = await mintClaims({ ...delegation, agent: 'agent-other' });
    expect(otherAgent.signed[0]?.sub).toBe('agent-other');
  });

  test('ends a token with its grant where the grant ends first', async () => {
    const expiresAt = new Date(now.getTime() + 60_000);
    const { minted, signed } = await mintClaims({ ...delegation, expiresAt });
    expect(signed[0]?.exp).toBe(nowSeconds + 60);
    expect(minted.value?.expiresIn).toBe(60);
  });

  test.each([
    [{ kind: 'autonomous' }, 'unknown grant kind "autonomous"; known: self, delegation'],
    [{ agent: undefined }, 'the grant grant_delegation names no agent'],
    [{ state: 'revoked' as const }, 'the grant grant_delegation is revoked'],
    [{ expiresAt: now }, 'the grant grant_delegation has ended'],
    [{ idleUntil: now }, 'the grant grant_delegation lapsed for want of use'],
  ])('mints nothing for a grant of %p, and says why', async (change, problem) => {
    const { minted, signed } = await mintClaims({ ...delegation, ...change });
    expect(minted).toEqual({ problem });
    expect(signed).toEqual([]);
  });

  test('mints nothing for a resource the grant is not for', async () => {
    const other = 'https://other.example.test/mcp';
    const { minted, signed } = await mintClaims(delegation, { resource: other });
    expect(minted).toEqual({
      problem: `the grant grant_delegation is for another resource than ${other}`,
    });
    expect(signed).toEqual([]);
  });
});
