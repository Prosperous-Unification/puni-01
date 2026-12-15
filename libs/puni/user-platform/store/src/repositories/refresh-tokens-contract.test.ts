import { describe, expect, test } from 'bun:test';
import type { PuniGrant } from '@puni-monorepo/user-platform-domain';

/** PostgreSQL too where a database the tests may empty is given, as in the gate's postgres part. */
const dialects =
  process.env['PUNI_TEST_POSTGRES_URL'] === undefined
    ? (['sqlite'] as const)
    : (['sqlite', 'postgres'] as const);

const now = new Date('2026-12-15T10:00:00Z');
const later = new Date('2026-12-16T10:00:00Z');

const grant: PuniGrant = {
  id: 'grant_consented',
  kind: 'delegation',
  organization: 'org-a',
  person: 'ada',
  agent: 'agent-1',
  client: 'client-1',
  scopes: ['mcp:read'],
  targets: [],
  audience: 'https://mcp.example.test/mcp',
  depth: 0,
  authorizedBy: 'consent',
  asThemself: false,
  consentReference: 'consent-1',
  version: 1,
  expiresAt: later,
  idleUntil: later,
  state: 'active',
};

async function openStore(dialect: 'sqlite' | 'postgres') {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { openComposedStore } = await import('./composed-store.test-host');
  return openComposedStore(dialect);
}

describe.each(dialects)('[p10] the repository of refresh tokens: %s', (dialect) => {
  test('spends a token once, before it expires, and keeps no token as it was given', async () => {
    const { refreshTokens, readRaw } = await openStore(dialect);
    const family = await refreshTokens.addFamily({ grant: grant.id, codeHash: 'code-hash' });
    expect(family).toMatchObject({ grant: grant.id, codeHash: 'code-hash', state: 'active' });
    const token = await refreshTokens.issue(family.id, later);
    expect(await readRaw('refresh_token', 'hash')).not.toContain(token);
    expect(await refreshTokens.spend('unknown', now)).toBeUndefined();
    expect(await refreshTokens.spend(token, now)).toEqual(family);
    expect(await refreshTokens.spend(token, now)).toBeUndefined();
    const expiring = await refreshTokens.issue(family.id, now);
    expect(await refreshTokens.spend(expiring, now)).toBeUndefined();
  });

  test('lists the families of a grant, revoked ones too, and none of another grant', async () => {
    const { refreshTokens } = await openStore(dialect);
    const bearer = await refreshTokens.addFamily({ grant: grant.id, codeHash: 'code-hash' });
    const bound = await refreshTokens.addFamily({ grant: grant.id, keyThumbprint: 'key-1' });
    await refreshTokens.addFamily({ grant: 'grant_other' });
    await refreshTokens.revokeFamily(bearer.id);
    const listed = await refreshTokens.familiesOfGrant(grant.id);
    expect([...listed].sort((left, right) => left.id.localeCompare(right.id))).toEqual(
      [{ ...bearer, state: 'revoked' as const }, bound].sort((left, right) =>
        left.id.localeCompare(right.id),
      ),
    );
    expect(await refreshTokens.familiesOfGrant('grant_none')).toEqual([]);
  });

  test('of two uses of one token at once, spends it for one', async () => {
    const { refreshTokens, transactionRunner, openConnections } = await openStore(dialect);
    const family = await refreshTokens.addFamily({ grant: grant.id });
    const token = await refreshTokens.issue(family.id, later);
    await openConnections(2);
    const spend = () => transactionRunner.run(() => refreshTokens.spend(token, now));
    const spent = await Promise.all([spend(), spend()]);
    expect(spent.filter((answer) => answer !== undefined)).toEqual([family]);
  });
});

describe.each(dialects)('[p10] the repository of consented grants: %s', (dialect) => {
  test('finds a grant by the consent reference it carries', async () => {
    const { grants, consentedGrants } = await openStore(dialect);
    await grants.add(grant);
    expect(await consentedGrants.byConsentReference('consent-1')).toEqual(grant);
    expect(await consentedGrants.byConsentReference('consent-2')).toBeUndefined();
  });
});
