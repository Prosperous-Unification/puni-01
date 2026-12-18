import { describe, expect, test } from 'bun:test';
import type { PuniGrant, PuniTarget } from '@puni-monorepo/user-platform-domain';

/** PostgreSQL too where a database the tests may empty is given, as in the gate's postgres part. */
const dialects =
  process.env['PUNI_TEST_POSTGRES_URL'] === undefined
    ? (['sqlite'] as const)
    : (['sqlite', 'postgres'] as const);

const later = new Date('2026-12-16T10:00:00Z');

const delegation = {
  id: 'grant_one',
  kind: 'delegation',
  organization: 'first',
  person: 'ada',
  session: 'session-1',
  agent: 'agent-1',
  client: 'client-1',
  scopes: ['mcp:read'],
  targets: ['org:first' as PuniTarget],
  audience: 'https://mcp.example',
  depth: 0,
  authorizedBy: 'consent',
  asThemself: false,
  consentReference: 'consent-1',
  version: 1,
  expiresAt: later,
  idleUntil: later,
  state: 'active',
} as const satisfies PuniGrant;

/** A store with Ada in two organizations, a client that registered itself and one a document describes. */
async function openStore(dialect: 'sqlite' | 'postgres') {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { openComposedStore } = await import('./composed-store.test-host');
  const store = await openComposedStore(dialect);
  await store.people.add({
    id: 'ada',
    name: 'Ada',
    email: 'ada@people.example',
    emailVerified: true,
  });
  for (const id of ['first', 'second']) await store.organizations.add({ id, name: id, slug: id });
  const now = new Date();
  const add = (model: string, row: Readonly<Record<string, unknown>>) =>
    // eslint-disable-next-line id-denylist -- better-auth's adapter names the row so
    store.authAdapter.create({ model, data: { ...row, createdAt: now, updatedAt: now } });
  await add('oauthClient', { clientId: 'client-1', redirectUris: [] });
  const document = 'https://client.example.test/metadata.json';
  await add('oauthClient', { clientId: document, clientDiscoveryId: document, redirectUris: [] });
  /** oauth-provider's consent row for `reference`, as its consent route writes one. */
  const addConsent = (reference: string) =>
    add('oauthConsent', {
      clientId: 'client-1',
      userId: 'ada',
      referenceId: reference,
      scopes: [],
    });
  const consentReferences = async () =>
    (await store.authAdapter.findMany<{ referenceId: string }>({ model: 'oauthConsent' }))
      .map(({ referenceId }) => referenceId)
      .toSorted();
  return { ...store, document, addConsent, consentReferences };
}

describe.each(dialects)('[p10] consent in the store: %s', (dialect) => {
  test('finds the implicit agent of a person and client in its organization alone', async () => {
    const { agents } = await openStore(dialect);
    const implicitFor = { person: 'ada', client: 'client-1' };
    const implicit = {
      id: 'implicit',
      kind: 'ai_agent',
      name: 'Ada',
      organization: 'first',
      owner: 'ada',
      implicitFor,
    } as const;
    await agents.add(implicit);
    expect(await agents.implicitOf({ ...implicitFor, organization: 'first' })).toEqual(implicit);
    expect(await agents.implicitOf({ ...implicitFor, organization: 'second' })).toBeUndefined();
    expect(
      await agents.implicitOf({ person: 'ada', client: 'other', organization: 'first' }),
    ).toBeUndefined();
  });

  test("deletes a delegation's consent row when a replacement or a lapse revokes it, and no other", async () => {
    const { grants, addConsent, consentReferences } = await openStore(dialect);
    for (const reference of ['consent-1', 'consent-2', 'consent-3']) await addConsent(reference);
    await grants.add(delegation);
    const lapsing = { ...delegation, id: 'grant_two', consentReference: 'consent-2' } as const;
    await grants.add(lapsing);
    await grants.replace({ ...delegation, scopes: [], version: 2 });
    expect(await consentReferences()).toEqual(['consent-1', 'consent-2', 'consent-3']);
    await grants.replace({ ...delegation, state: 'revoked', version: 3 });
    expect(await consentReferences()).toEqual(['consent-2', 'consent-3']);
    const lapsed = await grants.lapse({ id: lapsing.id, at: later, unusedSince: later });
    expect([lapsed, await consentReferences()]).toEqual(['lapsed', ['consent-3']]);
  });

  test('tells a client a metadata document describes from one that registered itself', async () => {
    const { clientOrigins, document } = await openStore(dialect);
    expect(await clientOrigins.originOf('client-1')).toBe('registration');
    expect(await clientOrigins.originOf(document)).toBe('metadata-document');
    expect(await clientOrigins.originOf('nobody')).toBeUndefined();
  });

  test("keeps an organization's DCR setting, allowed until it is refused", async () => {
    const { dcrSettings } = await openStore(dialect);
    expect(await dcrSettings.dcrSettingOf('first')).toBe('allowed');
    await dcrSettings.saveDcrSetting({ organization: 'first', dcr: 'refused' });
    expect(await dcrSettings.dcrSettingOf('first')).toBe('refused');
    expect(await dcrSettings.dcrSettingOf('second')).toBe('allowed');
    expect(await dcrSettings.dcrSettingOf('none')).toBeUndefined();
  });
});
